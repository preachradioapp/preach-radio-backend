/* eslint-disable @typescript-eslint/no-explicit-any */
import httpStatus from 'http-status';
import { JwtPayload } from 'jsonwebtoken';
import { Types } from 'mongoose';
import AppError from '../../error/appError';
import { errorLogger, logger } from '../../shared/logger';
import { endActiveRoom, getActiveRoom } from '../../utilities/hmsApi';
import redis from '../../utilities/redisClient';
import { StreamRoom } from '../liveStreaming/liveStreaming.model';
import { Station } from '../station/station.model';
import { USER_ROLE } from '../user/user.constant';
import { ENUM_LIVE_SESSION } from './liveSession.enum';
import { LiveEndReason } from './liveSession.interface';
import LiveSession from './liveSession.model';

/**
 * Live broadcast lifecycle (100ms), kept correct even when webhooks are late, repeated or lost:
 *
 * - Webhooks (idempotent by event id) track the session, host presence and recording.
 * - The worker ends a session whose host has been gone longer than the grace period
 *   (`LIVE_HOST_GRACE_SECONDS`, default 5 min), and reconciles with 100ms so a missed
 *   webhook can't leave a session "live" forever.
 * - The studio status endpoint double-checks with 100ms before offering "Rejoin".
 */

export const LIVE_HOST_GRACE_SECONDS = Math.max(30, Number(process.env.LIVE_HOST_GRACE_SECONDS) || 300);
/** 100ms template roles that count as the host (comma separated). */
const HOST_ROLES = new Set(
    (process.env.HMS_HOST_ROLES || 'host,broadcaster')
        .split(',')
        .map((r) => r.trim().toLowerCase())
        .filter(Boolean)
);
export const isHostRole = (role: unknown) => typeof role === 'string' && HOST_ROLES.has(role.toLowerCase());

const ACTIVE = ENUM_LIVE_SESSION.ACTIVE;
const ENDED = ENUM_LIVE_SESSION.ENDED;
const WORKER_TICK_MS = 20_000;
const RECONCILE_EVERY_TICKS = 6; // ≈ every 2 minutes
const END_LEASE_MS = 60_000;

// ───────────────────────────────────────────────────────────── session helpers

/** Mark ended (first reason wins, so a later `session.close` doesn't overwrite "host_timeout"). */
export const markSessionEnded = async (filter: Record<string, unknown>, reason: LiveEndReason) => {
    const res = await LiveSession.updateMany({ ...filter, status: ACTIVE }, [
        {
            $set: {
                status: ENDED,
                endedAt: { $ifNull: ['$endedAt', '$$NOW'] },
                endReason: { $ifNull: ['$endReason', reason] },
                hostPeers: 0,
                endLockUntil: null,
                duration: {
                    $ifNull: ['$duration', { $divide: [{ $subtract: ['$$NOW', { $ifNull: ['$session_started_at', '$createdAt'] }] }, 1000] }],
                },
            },
        },
    ]);
    if (res.modifiedCount) await redis.del('home:data').catch(() => undefined);
    return res.modifiedCount;
};

/** The session row for a 100ms session, created from its room if `session.open` hasn't arrived yet. */
const ensureSession = async (data: { room_id?: string; session_id?: string; session_started_at?: string }) => {
    if (!data?.session_id || !data?.room_id) return null;
    const existing = await LiveSession.findOne({ session_id: data.session_id }).select('_id status').lean();
    if (existing) return existing;

    const room = await StreamRoom.findOne({ room_id: data.room_id }).lean();
    if (!room) {
        logger.warn(`100ms event for unknown room ${data.room_id}`);
        return null;
    }
    // One live session per room: anything still "active" there is stale.
    await markSessionEnded({ streamRoom: room._id, session_id: { $ne: data.session_id } }, 'reconciled');
    await LiveSession.updateOne(
        { session_id: data.session_id },
        {
            $setOnInsert: {
                session_id: data.session_id,
                room_id: data.room_id,
                streamRoom: room._id,
                creator: room.creator ?? null,
                station: room.station ?? null,
                name: room.nextTitle ?? '',
                description: room.nextDescription ?? '',
                coverImage: room.nextCover ?? '',
                session_started_at: data.session_started_at ? new Date(data.session_started_at) : new Date(),
                status: ACTIVE,
                hostPeers: 0,
                // Station broadcasts are public; creators choose (toggle-private-public).
                isPublic: Boolean(room.station),
            },
        },
        { upsert: true }
    );
    await redis.del('home:data').catch(() => undefined);
    return LiveSession.findOne({ session_id: data.session_id }).select('_id status').lean();
};

/** `s3://<bucket>/path` → `${CLOUDFRONT_URL}/path` (the bucket 100ms writes recordings to). */
const recordingUrlFrom = (s3Path: unknown) => {
    if (typeof s3Path !== 'string' || !s3Path) return null;
    if (/^https?:\/\//.test(s3Path)) return s3Path;
    const key = s3Path.replace(/^s3:\/\/[^/]+/, '');
    const base = (process.env.CLOUDFRONT_URL ?? '').replace(/\/$/, '');
    return base ? `${base}${key.startsWith('/') ? key : `/${key}`}` : null;
};

// ───────────────────────────────────────────────────────────── webhooks

/** First time we see this event id? (100ms retries deliveries.) Without Redis, process it. */
const firstDelivery = async (eventId: unknown) => {
    if (typeof eventId !== 'string' || !eventId) return true;
    try {
        return (await redis.set(`hms:event:${eventId}`, '1', 'EX', 86_400, 'NX')) === 'OK';
    } catch {
        return true;
    }
};

export const handleHmsEvent = async (event: any) => {
    if (!event?.type) return;
    if (!(await firstDelivery(event.id))) return;
    const data = event.data ?? {};

    switch (event.type) {
        case 'session.open.success':
            await ensureSession(data);
            return;

        case 'peer.join.success': {
            if (!isHostRole(data.role)) return;
            await ensureSession(data);
            await LiveSession.updateOne({ session_id: data.session_id, status: ACTIVE }, { $inc: { hostPeers: 1 }, $set: { hostLeftAt: null } });
            return;
        }

        case 'peer.leave.success': {
            if (!isHostRole(data.role)) return;
            // Atomic: decrement (never below 0); the grace period starts when the last host leaves.
            await LiveSession.updateOne({ session_id: data.session_id, status: ACTIVE }, [
                { $set: { hostPeers: { $max: [0, { $subtract: [{ $ifNull: ['$hostPeers', 0] }, 1] }] } } },
                { $set: { hostLeftAt: { $cond: [{ $lte: ['$hostPeers', 0] }, { $ifNull: ['$hostLeftAt', '$$NOW'] }, null] } } },
            ]);
            return;
        }

        case 'session.close.success':
            await markSessionEnded({ session_id: data.session_id }, 'room_closed');
            return;

        case 'beam.started.success':
        case 'recording.started.success':
            await LiveSession.updateOne({ session_id: data.session_id, recordingStatus: { $ne: 'ready' } }, { $set: { recordingStatus: 'recording' } });
            return;

        case 'beam.recording.success': {
            const url = recordingUrlFrom(data.recording_path);
            if (!url) {
                errorLogger.error('Recording finished but CLOUDFRONT_URL / recording_path is missing', { session: data.session_id });
                await LiveSession.updateOne({ session_id: data.session_id }, { $set: { recordingStatus: 'failed' } });
                return;
            }
            await LiveSession.updateOne(
                { session_id: data.session_id },
                {
                    $set: {
                        recording_presigned_url: url,
                        recordingStatus: 'ready',
                        ...(Number(data.duration) > 0 ? { duration: Number(data.duration) } : {}),
                    },
                }
            );
            await redis.del('home:data').catch(() => undefined);
            return;
        }

        case 'beam.failure':
        case 'recording.failed':
            await LiveSession.updateOne({ session_id: data.session_id, recordingStatus: { $ne: 'ready' } }, { $set: { recordingStatus: 'failed' } });
            errorLogger.error('100ms recording failed', { session: data.session_id, error: data.error_message ?? data.error });
            return;

        default:
            return;
    }
};

// ───────────────────────────────────────────────────────────── worker

/** End sessions whose host has been away longer than the grace period. */
export const endTimedOutSessions = async () => {
    let ended = 0;
    for (let i = 0; i < 20; i += 1) {
        const now = new Date();
        const session: any = await LiveSession.findOneAndUpdate(
            {
                status: ACTIVE,
                hostPeers: { $lte: 0 },
                hostLeftAt: { $ne: null, $lte: new Date(now.getTime() - LIVE_HOST_GRACE_SECONDS * 1000) },
                $or: [{ endLockUntil: null }, { endLockUntil: { $lte: now } }],
            },
            { $set: { endLockUntil: new Date(now.getTime() + END_LEASE_MS) } },
            { new: true }
        ).lean();
        if (!session) break;

        const res = await endActiveRoom(session.room_id, 'The host disconnected');
        if (res.ok) {
            await markSessionEnded({ _id: session._id }, 'host_timeout');
            logger.info(`Live ${session.session_id} ended: host away > ${LIVE_HOST_GRACE_SECONDS}s`);
            ended += 1;
        } else {
            // Lease stays: retried after it expires.
            errorLogger.error('Could not end timed-out live', { session: session.session_id, error: res.error });
        }
    }
    return ended;
};

/**
 * Compare "active" sessions with 100ms. Ends what 100ms says isn't live; fixes host presence
 * when a join/leave webhook was missed. Does nothing when 100ms can't be reached.
 */
export const reconcileActiveSessions = async () => {
    const sessions: any[] = await LiveSession.find({ status: ACTIVE, createdAt: { $lte: new Date(Date.now() - 60_000) } })
        .select('_id room_id session_id hostPeers hostLeftAt')
        .limit(100)
        .lean();
    for (const s of sessions) {
        const state = await getActiveRoom(s.room_id);
        if (!state.known) continue;
        if (!state.active || (state.sessionId && state.sessionId !== s.session_id)) {
            await markSessionEnded({ _id: s._id }, 'reconciled');
            continue;
        }
        const hosts = state.peers.filter((p) => isHostRole(p.role)).length;
        if (hosts > 0 && (s.hostLeftAt || s.hostPeers !== hosts)) {
            await LiveSession.updateOne({ _id: s._id }, { $set: { hostPeers: hosts, hostLeftAt: null } });
        } else if (hosts === 0 && (s.hostPeers > 0 || !s.hostLeftAt)) {
            await LiveSession.updateOne({ _id: s._id }, { $set: { hostPeers: 0, hostLeftAt: s.hostLeftAt ?? new Date() } });
        }
    }
};

let timer: ReturnType<typeof setInterval> | null = null;
let ticks = 0;
let running = false;
const tick = async () => {
    if (running) return;
    running = true;
    try {
        if (ticks % RECONCILE_EVERY_TICKS === 0) await reconcileActiveSessions();
        await endTimedOutSessions();
    } catch (err) {
        errorLogger.error('Live worker tick failed', err);
    } finally {
        ticks += 1;
        running = false;
    }
};

export const startLiveWorker = () => {
    if (timer) return;
    timer = setInterval(() => void tick(), WORKER_TICK_MS);
    timer.unref();
    void tick();
};
export const stopLiveWorker = () => {
    if (timer) clearInterval(timer);
    timer = null;
};

// ───────────────────────────────────────────────────────────── host API

/** The caller's studio room: a creator's own, or the station's for admins. */
export const findRoomFor = async (user: JwtPayload) => {
    if (user?.role === USER_ROLE.creator) return StreamRoom.findOne({ creator: user.profileId }).lean();
    if (user?.role === USER_ROLE.superAdmin || user?.role === USER_ROLE.admin) {
        const station = await Station.findOne().select('_id').lean();
        return station ? StreamRoom.findOne({ station: station._id }).lean() : null;
    }
    return null;
};

/** Short cache so a polling dashboard doesn't call 100ms on every request. */
const liveCheckCache = new Map<string, { at: number; state: Awaited<ReturnType<typeof getActiveRoom>> }>();
const checkRoom = async (roomId: string) => {
    const hit = liveCheckCache.get(roomId);
    if (hit && Date.now() - hit.at < 5_000) return hit.state;
    const state = await getActiveRoom(roomId);
    liveCheckCache.set(roomId, { at: Date.now(), state });
    return state;
};

/** Tests / after an explicit end: forget cached 100ms answers. */
export const clearLiveCheckCache = () => liveCheckCache.clear();

/** Everything the studio screen needs, verified against 100ms. */
export const getStudioStatus = async (user: JwtPayload) => {
    const room: any = await findRoomFor(user);
    if (!room) return { room: null, session: null, graceSeconds: LIVE_HOST_GRACE_SECONDS };

    let session: any = await LiveSession.findOne({ streamRoom: room._id, status: ACTIVE }).sort({ createdAt: -1 }).lean();
    let viewers: number | null = null;
    if (session) {
        const state = await checkRoom(room.room_id);
        if (state.known && (!state.active || (state.sessionId && state.sessionId !== session.session_id))) {
            await markSessionEnded({ _id: session._id }, 'reconciled');
            session = null;
        } else if (state.known && state.active) {
            const hosts = state.peers.filter((p) => isHostRole(p.role)).length;
            viewers = state.peers.length - hosts;
            if (hosts > 0 && session.hostLeftAt) {
                await LiveSession.updateOne({ _id: session._id }, { $set: { hostPeers: hosts, hostLeftAt: null } });
                session = { ...session, hostPeers: hosts, hostLeftAt: null };
            } else if (hosts === 0 && !session.hostLeftAt) {
                const now = new Date();
                await LiveSession.updateOne({ _id: session._id }, { $set: { hostPeers: 0, hostLeftAt: now } });
                session = { ...session, hostPeers: 0, hostLeftAt: now };
            }
        }
    }

    const hostCode = (room.roomCodes ?? []).find((c: any) => isHostRole(c.role) && c.enabled !== false)?.code ?? null;
    return {
        room: {
            id: room._id,
            roomId: room.room_id,
            hostCode,
            next: { title: room.nextTitle ?? '', description: room.nextDescription ?? '', coverImage: room.nextCover ?? '' },
        },
        session: session
            ? {
                  id: session._id,
                  sessionId: session.session_id,
                  title: session.name ?? '',
                  description: session.description ?? '',
                  coverImage: session.coverImage ?? '',
                  startedAt: session.session_started_at ?? session.createdAt,
                  hostConnected: (session.hostPeers ?? 0) > 0,
                  hostLeftAt: session.hostLeftAt ?? null,
                  graceEndsAt: session.hostLeftAt ? new Date(new Date(session.hostLeftAt).getTime() + LIVE_HOST_GRACE_SECONDS * 1000) : null,
                  recordingStatus: session.recordingStatus ?? 'none',
                  viewers,
              }
            : null,
        graceSeconds: LIVE_HOST_GRACE_SECONDS,
    };
};

/** Title / description / cover for the next broadcast (and the current one, if live). */
export const updateStudioDetails = async (user: JwtPayload, body: { title?: string; description?: string; coverImage?: string }) => {
    const room: any = await findRoomFor(user);
    if (!room) throw new AppError(httpStatus.NOT_FOUND, 'Create your live room first');
    const set: Record<string, string> = {};
    if (body.title !== undefined) set.nextTitle = body.title.trim();
    if (body.description !== undefined) set.nextDescription = body.description.trim();
    if (body.coverImage !== undefined) set.nextCover = body.coverImage.trim();
    await StreamRoom.updateOne({ _id: room._id }, { $set: set });
    await LiveSession.updateOne(
        { streamRoom: room._id, status: ACTIVE },
        {
            $set: {
                ...(set.nextTitle !== undefined ? { name: set.nextTitle } : {}),
                ...(set.nextDescription !== undefined ? { description: set.nextDescription } : {}),
                ...(set.nextCover !== undefined ? { coverImage: set.nextCover } : {}),
            },
        }
    );
    return getStudioStatus(user);
};

/** "End broadcast": ends it for everyone on 100ms, then here. */
export const endStudioBroadcast = async (user: JwtPayload) => {
    const room: any = await findRoomFor(user);
    if (!room) throw new AppError(httpStatus.NOT_FOUND, 'Live room not found');
    const res = await endActiveRoom(room.room_id, 'The host ended the broadcast');
    if (!res.ok) {
        errorLogger.error('End broadcast failed', { room: room.room_id, error: res.error });
        throw new AppError(httpStatus.BAD_GATEWAY, 'Couldn’t reach the live service to end the broadcast. Please try again.');
    }
    liveCheckCache.delete(room.room_id);
    await markSessionEnded({ streamRoom: new Types.ObjectId(String(room._id)) }, 'host_ended');
    return { ended: true };
};
