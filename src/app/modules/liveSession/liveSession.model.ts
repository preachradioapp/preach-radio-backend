import mongoose, { Schema } from 'mongoose';
import { ENUM_LIVE_SESSION } from './liveSession.enum';
import { ILiveSession, LIVE_END_REASONS, RECORDING_STATUS } from './liveSession.interface';

const liveSessionSchema: Schema<ILiveSession> = new Schema(
    {
        creator: {
            type: Schema.Types.ObjectId,
            ref: 'Creator',
            default: null,
        },

        station: {
            type: Schema.Types.ObjectId,
            ref: 'Station',
            default: null,
        },

        name: {
            type: String,
            default: '',
        },
        description: {
            type: String,
            default: '',
        },
        streamRoom: {
            type: Schema.Types.ObjectId,
            ref: 'StreamRoom',
            required: true,
        },
        room_id: {
            type: String,
            required: true,
        },
        session_id: {
            type: String,
            required: true,
            unique: true,
        },
        status: {
            type: String,
            enum: Object.values(ENUM_LIVE_SESSION),
            default: ENUM_LIVE_SESSION.ACTIVE,
            required: true,
        },
        recording_presigned_url: {
            type: String,
            default: '',
        },
        session_started_at: {
            type: Date,
            default: null,
        },
        duration: {
            type: Number,
            default: null,
        },
        coverImage: {
            type: String,
            default: '',
        },
        isPublic: {
            type: Boolean,
            default: false,
        },
    },
    {
        timestamps: true,
    }
);

// Lifecycle (filled by the 100ms webhooks and the live worker).
liveSessionSchema.add({
    /** Host peers currently connected (a host may join from two tabs). */
    hostPeers: { type: Number, default: 0 },
    /** Set when the last host left; cleared when a host comes back. */
    hostLeftAt: { type: Date, default: null },
    endedAt: { type: Date, default: null },
    endReason: { type: String, enum: [...LIVE_END_REASONS, null], default: null },
    recordingStatus: { type: String, enum: RECORDING_STATUS, default: 'none' },
    /** Worker lease so only one instance ends a session. */
    endLockUntil: { type: Date, default: null },
});

// The live worker: active sessions whose host has left.
liveSessionSchema.index({ status: 1, hostLeftAt: 1 });
liveSessionSchema.index({ streamRoom: 1, status: 1 });

// Create the model
const LiveSession = mongoose.model<ILiveSession>(
    'LiveSession',
    liveSessionSchema
);

export default LiveSession;
