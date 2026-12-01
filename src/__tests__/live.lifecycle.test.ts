/* eslint-env node */
/* eslint-disable @typescript-eslint/no-var-requires, @typescript-eslint/no-explicit-any */
/** Live lifecycle: idempotent webhooks, host presence, grace-period auto-end, reconciliation, studio status. */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

process.env.LIVE_HOST_GRACE_SECONDS = '60';
process.env.HMS_ACCESS_KEY = 'k';
process.env.HMS_SECRET = 's';
process.env.CLOUDFRONT_URL = 'https://cdn.example.com';

const store = new Map<string, string>();
const fakeRedis: any = {
    on: () => fakeRedis,
    get: async (k: string) => store.get(k) ?? null,
    set: async (k: string, v: string, ...args: string[]) => {
        if (args.includes('NX') && store.has(k)) return null;
        store.set(k, v);
        return 'OK';
    },
    del: async () => 0,
};
const redisPath = require.resolve('../app/utilities/redisClient');
require.cache[redisPath] = { id: redisPath, filename: redisPath, loaded: true, exports: { __esModule: true, default: fakeRedis } } as any;

const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const LiveSession = require('../app/modules/liveSession/liveSession.model').default;
const { StreamRoom } = require('../app/modules/liveStreaming/liveStreaming.model');
const { Station } = require('../app/modules/station/station.model');
const live = require('../app/modules/liveSession/live.lifecycle');

// 100ms API mock
let activeRoom: { status: number; body?: any } = { status: 404 };
let peers: Record<string, { role: string }> = {};
let endRoomStatus = 200;
const endCalls: string[] = [];
const realFetch = globalThis.fetch;
before(() => {
    (globalThis as any).fetch = async (url: string) => {
        const u = String(url);
        const json = (status: number, body: any) => ({ ok: status < 300, status, json: async () => body }) as any;
        if (u.endsWith('/end-room')) {
            endCalls.push(u);
            return json(endRoomStatus, {});
        }
        if (u.endsWith('/peers')) return json(200, { peers });
        if (u.includes('/active-rooms/')) return json(activeRoom.status, activeRoom.body ?? {});
        return json(404, {});
    };
});
after(() => {
    (globalThis as any).fetch = realFetch;
});

let mongo: any;
let room: any;
before(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
});
after(async () => {
    await mongoose.disconnect();
    await mongo?.stop();
});
beforeEach(async () => {
    await Promise.all(['livesessions', 'streamrooms', 'stations'].map((c) => mongoose.connection.collection(c).deleteMany({})));
    store.clear();
    endCalls.length = 0;
    endRoomStatus = 200;
    activeRoom = { status: 404 };
    peers = {};
    live.clearLiveCheckCache();
    const station = await Station.create({ name: 'Preach Radio', location: { type: 'Point', coordinates: [0, 0] } }).catch(async () =>
        mongoose.connection.collection('stations').insertOne({ name: 'Preach Radio' }).then((r: any) => ({ _id: r.insertedId }))
    );
    room = await StreamRoom.create({
        station: station._id,
        name: 'r',
        room_id: 'room-1',
        roomCodes: [{ id: 'c1', code: 'host-code', room_id: 'room-1', role: 'host', enabled: true, created_at: 'x', updated_at: 'x' }],
        nextTitle: 'Sunday Service',
    });
});

const admin = { role: 'superAdmin', profileId: 'admin' };
const ev = (type: string, data: Record<string, unknown>, id = `${type}-${Math.random()}`) => live.handleHmsEvent({ id, type, data: { room_id: 'room-1', session_id: 's1', ...data } });
const session = () => LiveSession.findOne({ session_id: 's1' }).lean();

describe('webhooks', () => {
    it('session.open creates the session once (duplicates ignored) with the prepared title, public for the station', async () => {
        await ev('session.open.success', { session_started_at: new Date().toISOString() }, 'evt-1');
        await ev('session.open.success', {}, 'evt-1');
        assert.equal(await LiveSession.countDocuments(), 1);
        const s = await session();
        assert.equal(s.name, 'Sunday Service');
        assert.equal(s.status, 'active');
        assert.equal(s.isPublic, true);
    });

    it('a peer.join before session.open still creates the session; host presence is counted across tabs', async () => {
        await ev('peer.join.success', { role: 'host' });
        await ev('peer.join.success', { role: 'host' });
        await ev('peer.join.success', { role: 'viewer' });
        assert.equal((await session()).hostPeers, 2);
        await ev('peer.leave.success', { role: 'host' });
        let s = await session();
        assert.equal(s.hostPeers, 1);
        assert.equal(s.hostLeftAt, null);
        await ev('peer.leave.success', { role: 'host' });
        s = await session();
        assert.equal(s.hostPeers, 0);
        assert.ok(s.hostLeftAt instanceof Date);
        await ev('peer.join.success', { role: 'host' }); // came back within the grace period
        assert.equal((await session()).hostLeftAt, null);
    });

    it('recording: started → ready with a CloudFront URL', async () => {
        await ev('session.open.success', {});
        await ev('beam.started.success', {});
        assert.equal((await session()).recordingStatus, 'recording');
        await ev('beam.recording.success', { recording_path: 's3://any-bucket/beam/room-1/s1.mp4', duration: 120 });
        const s = await session();
        assert.equal(s.recordingStatus, 'ready');
        assert.equal(s.recording_presigned_url, 'https://cdn.example.com/beam/room-1/s1.mp4');
        assert.equal(s.duration, 120);
    });

    it('session.close ends it, but keeps the first end reason', async () => {
        await ev('session.open.success', {});
        await live.markSessionEnded({ session_id: 's1' }, 'host_ended');
        await ev('session.close.success', {});
        const s = await session();
        assert.equal(s.status, 'ended');
        assert.equal(s.endReason, 'host_ended');
    });
});

describe('worker', () => {
    it('ends a session once the host has been away longer than the grace period (not before)', async () => {
        await ev('peer.join.success', { role: 'host' });
        await ev('peer.leave.success', { role: 'host' });
        assert.equal(await live.endTimedOutSessions(), 0); // just left
        await LiveSession.updateOne({ session_id: 's1' }, { $set: { hostLeftAt: new Date(Date.now() - 61_000) } });
        assert.equal(await live.endTimedOutSessions(), 1);
        assert.equal(endCalls.length, 1);
        const s = await session();
        assert.equal(s.status, 'ended');
        assert.equal(s.endReason, 'host_timeout');
    });

    it('if 100ms can’t be reached it retries later instead of marking it ended', async () => {
        await ev('peer.join.success', { role: 'host' });
        await ev('peer.leave.success', { role: 'host' });
        await LiveSession.updateOne({ session_id: 's1' }, { $set: { hostLeftAt: new Date(Date.now() - 61_000) } });
        endRoomStatus = 503;
        assert.equal(await live.endTimedOutSessions(), 0);
        assert.equal((await session()).status, 'active');
    });

    it('reconcile: ends what 100ms says is not live; fixes a missed host leave', async () => {
        await ev('peer.join.success', { role: 'host' });
        await mongoose.connection.collection('livesessions').updateOne({ session_id: 's1' }, { $set: { createdAt: new Date(Date.now() - 120_000) } });
        // Live, but the host is gone and we missed peer.leave.
        activeRoom = { status: 200, body: { active: true, session: { id: 's1' } } };
        peers = { v1: { role: 'viewer' } };
        await live.reconcileActiveSessions();
        let s = await session();
        assert.equal(s.hostPeers, 0);
        assert.ok(s.hostLeftAt);
        // 100ms: nothing live → ended.
        activeRoom = { status: 404 };
        await live.reconcileActiveSessions();
        s = await session();
        assert.equal(s.status, 'ended');
        assert.equal(s.endReason, 'reconciled');
    });
});

describe('studio', () => {
    it('status offers rejoin with the grace deadline and viewer count, verified with 100ms', async () => {
        await ev('peer.join.success', { role: 'host' });
        await ev('peer.leave.success', { role: 'host' });
        activeRoom = { status: 200, body: { active: true, session: { id: 's1' } } };
        peers = { v1: { role: 'viewer' }, v2: { role: 'viewer' } };
        const st = await live.getStudioStatus(admin);
        assert.equal(st.room.hostCode, 'host-code');
        assert.equal(st.session.hostConnected, false);
        assert.equal(st.session.viewers, 2);
        assert.ok(new Date(st.session.graceEndsAt).getTime() > Date.now());
    });

    it('status drops a session 100ms says is over (no stale "Rejoin")', async () => {
        await ev('session.open.success', {});
        activeRoom = { status: 404 };
        const st = await live.getStudioStatus(admin);
        assert.equal(st.session, null);
        assert.equal((await session()).endReason, 'reconciled');
    });

    it('end broadcast ends it on 100ms and here; fails loudly if 100ms is down', async () => {
        await ev('session.open.success', {});
        endRoomStatus = 500;
        await assert.rejects(live.endStudioBroadcast(admin), /Couldn’t reach/);
        assert.equal((await session()).status, 'active');
        endRoomStatus = 200;
        await live.endStudioBroadcast(admin);
        const s = await session();
        assert.equal(s.status, 'ended');
        assert.equal(s.endReason, 'host_ended');
    });

    it('details are saved for the next broadcast and applied to the live one', async () => {
        await ev('session.open.success', {});
        await live.updateStudioDetails(admin, { title: 'Evening Prayer', description: 'Join us' });
        assert.equal((await StreamRoom.findById(room._id).lean()).nextTitle, 'Evening Prayer');
        assert.equal((await session()).name, 'Evening Prayer');
    });
});
