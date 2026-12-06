import { model, Schema, Types } from 'mongoose';

/** A seen podcast comes back into the "fresh" clip feed after this many days. */
export const SEEN_TTL_DAYS = 90;

export interface ISeenPodcast {
    /** Profile id (NormalUser / Creator), like WatchHistory. */
    user: Types.ObjectId;
    podcast: Types.ObjectId;
    /** Last time it was seen; seeing it again restarts the 90 days. */
    seenAt: Date;
}

/**
 * What a user has actually watched in the clip feed (≥ half or 10 s). Separate from watch history,
 * which keeps only the latest 50 per user. One small row per (user, podcast); MongoDB deletes rows
 * on its own after `SEEN_TTL_DAYS`.
 */
const seenPodcastSchema = new Schema<ISeenPodcast>(
    {
        user: { type: Schema.Types.ObjectId, required: true },
        podcast: { type: Schema.Types.ObjectId, ref: 'Podcast', required: true },
        seenAt: { type: Date, default: Date.now },
    },
    { versionKey: false }
);

seenPodcastSchema.index({ user: 1, podcast: 1 }, { unique: true });
seenPodcastSchema.index({ user: 1, seenAt: 1 }); // a user's seen list, oldest / newest first
seenPodcastSchema.index({ seenAt: 1 }, { expireAfterSeconds: SEEN_TTL_DAYS * 24 * 60 * 60 });

const SeenPodcast = model<ISeenPodcast>('SeenPodcast', seenPodcastSchema);

export default SeenPodcast;
