/** Preach Clips (reels) may be at most 2 minutes long. */
export const CLIP_MAX_SECONDS = 120;

/**
 * Which podcasts count as clips (reels).
 *
 * New and edited content is classified explicitly with `type: 'clip'`.
 * Records created before `type` existed have no `type` field; for those we keep
 * the duration rule each screen already used (`legacyMaxDuration`), so old data
 * shows up exactly where it did before.
 */
export const clipFilter = (legacyMaxDuration = 60) => ({
    $or: [
        { type: 'clip' },
        { type: { $exists: false }, duration: { $lte: legacyMaxDuration } },
    ],
});

/** Full episodes: everything that is not a clip under the same rules. */
export const episodeFilter = (legacyMaxDuration = 60) => ({
    $nor: clipFilter(legacyMaxDuration).$or,
});

/**
 * Builds the type filter from list query params.
 *   ?type=clip | ?type=episode   (new)
 *   ?reels=1                     (existing apps; same as type=clip)
 */
export const typeFilterFromQuery = (
    query: Record<string, unknown>,
    legacyMaxDuration = 60
) => {
    if (query.type === 'clip' || query.reels)
        return clipFilter(legacyMaxDuration);
    if (query.type === 'episode') return episodeFilter(legacyMaxDuration);
    return null;
};

/**
 * Play counting (`totalView`). A play counts only after the listener has heard at least
 * this share of the media (client rule: half). Media with no known length needs
 * `PLAY_MIN_SECONDS_UNKNOWN_LENGTH` seconds instead.
 */
export const PLAY_COUNT_RATIO = 0.5;
export const PLAY_MIN_SECONDS_UNKNOWN_LENGTH = 30;
/** Clients report whole seconds; this much rounding slack is allowed. */
export const PLAY_SECONDS_TOLERANCE = 1;
/** Upper bound for a reported listen (24 h); anything above is rejected by validation. */
export const PLAY_MAX_REPORTED_SECONDS = 24 * 60 * 60;
