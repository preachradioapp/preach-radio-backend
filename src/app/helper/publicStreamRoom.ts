/**
 * Public view of a stream room for listener-facing responses (top creators, station, home data).
 *
 * A room stores a 100ms room code for every template role, including the host's. Anyone holding the
 * host code can broadcast as that creator / the station, so only viewer roles are returned here.
 * Viewer roles come from `HMS_VIEWER_ROLES` (comma separated); the default covers the current template.
 */
const VIEWER_ROLES = new Set(
    (process.env.HMS_VIEWER_ROLES || 'participants,viewer,viewer-realtime,hls-viewer')
        .split(',')
        .map((r) => r.trim().toLowerCase())
        .filter(Boolean)
);

type RoomCode = { role?: unknown; code?: unknown; enabled?: unknown };
type Room = { _id?: unknown; room_id?: unknown; name?: unknown; status?: unknown; roomCodes?: RoomCode[] };

export const isViewerRole = (role: unknown) => typeof role === 'string' && VIEWER_ROLES.has(role.toLowerCase());

export const publicStreamRoom = (room: Room | null | undefined) => {
    if (!room || !room._id) return null;
    return {
        _id: room._id,
        room_id: room.room_id,
        name: room.name,
        status: room.status,
        roomCodes: (Array.isArray(room.roomCodes) ? room.roomCodes : [])
            .filter((c) => c && c.enabled !== false && isViewerRole(c.role) && typeof c.code === 'string' && c.code)
            .map((c) => ({ role: c.role, code: c.code, enabled: true })),
    };
};
