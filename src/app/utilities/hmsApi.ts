/* eslint-disable @typescript-eslint/no-explicit-any */
import { HMS_ENDPOINT } from '../constant';
import { getMgmToken } from './getMgmToken';

const TIMEOUT_MS = 10_000;

export interface HmsResponse<T = any> {
    ok: boolean;
    status: number;
    data: T | null;
    /** Network error / timeout (no HTTP status). */
    networkError?: string;
}

/** One call to the 100ms management API. Never throws; callers decide what a failure means. */
export const hmsRequest = async <T = any>(path: string, init: { method?: string; body?: unknown } = {}): Promise<HmsResponse<T>> => {
    try {
        const res = await fetch(`${HMS_ENDPOINT}${path}`, {
            method: init.method ?? 'GET',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${getMgmToken()}`,
            },
            body: init.body === undefined ? undefined : JSON.stringify(init.body),
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        const data = (await res.json().catch(() => null)) as T | null;
        return { ok: res.ok, status: res.status, data };
    } catch (e: any) {
        return { ok: false, status: 0, data: null, networkError: String(e?.message ?? e) };
    }
};

export type ActiveRoomState =
    | { known: true; active: true; sessionId: string | null; peers: { id: string; role: string }[] }
    | { known: true; active: false }
    /** 100ms couldn't be asked (network / 5xx / auth): don't act on it. */
    | { known: false; error: string };

/**
 * Is a session running in this room right now, and who is in it?
 * `GET /active-rooms/{room_id}` answers 404 when nothing is live.
 */
export const getActiveRoom = async (roomId: string): Promise<ActiveRoomState> => {
    const room = await hmsRequest<any>(`/active-rooms/${encodeURIComponent(roomId)}`);
    if (room.status === 404) return { known: true, active: false };
    if (!room.ok || !room.data) return { known: false, error: room.networkError ?? `100ms ${room.status}` };
    if (room.data.active === false) return { known: true, active: false };

    const peersRes = await hmsRequest<any>(`/active-rooms/${encodeURIComponent(roomId)}/peers`);
    const peerMap = peersRes.ok && peersRes.data?.peers ? peersRes.data.peers : {};
    const peers = Object.entries(peerMap).map(([id, p]: [string, any]) => ({ id, role: String(p?.role ?? '') }));
    return { known: true, active: true, sessionId: room.data?.session?.id ?? null, peers };
};

/**
 * End the live session for everyone. `lock: false` keeps the room usable for the next broadcast.
 * Ending a room that has no live session is treated as success.
 */
export const endActiveRoom = async (roomId: string, reason: string): Promise<{ ok: boolean; error?: string }> => {
    const res = await hmsRequest(`/active-rooms/${encodeURIComponent(roomId)}/end-room`, {
        method: 'POST',
        body: { reason, lock: false },
    });
    if (res.ok || res.status === 404) return { ok: true };
    return { ok: false, error: res.networkError ?? `100ms ${res.status}: ${JSON.stringify(res.data ?? {}).slice(0, 200)}` };
};

/** Room codes (one per role). `null` = 100ms couldn't be asked; `[]` = the room has none / doesn't exist. */
export const getRoomCodes = async (roomId: string): Promise<any[] | null> => {
    const res = await hmsRequest<any>(`/room-codes/room/${encodeURIComponent(roomId)}`);
    if (res.status === 404) return [];
    if (!res.ok) return null;
    return Array.isArray(res.data?.data) ? res.data.data : [];
};
