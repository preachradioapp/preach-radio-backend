import { Types } from 'mongoose';
import { ENUM_LIVE_SESSION } from './liveSession.enum';

export interface ILiveSession {
    creator: Types.ObjectId;
    station: Types.ObjectId;
    coverImage: string;
    name: string;
    description: string;
    room_id: string;
    streamRoom: Types.ObjectId;
    session_id: string;
    session_started_at: Date;
    status: (typeof ENUM_LIVE_SESSION)[keyof typeof ENUM_LIVE_SESSION];
    recording_presigned_url: string;
    duration: number;
    isPublic: boolean;
    hostPeers?: number;
    hostLeftAt?: Date | null;
    endedAt?: Date | null;
    endReason?: LiveEndReason | null;
    recordingStatus?: RecordingStatus;
    endLockUntil?: Date | null;
}

/** host_ended: End broadcast · host_timeout: host away past the grace period · room_closed: 100ms closed it · reconciled: 100ms says nothing is live */
export const LIVE_END_REASONS = ['host_ended', 'host_timeout', 'room_closed', 'reconciled'] as const;
export type LiveEndReason = (typeof LIVE_END_REASONS)[number];
export const RECORDING_STATUS = ['none', 'recording', 'ready', 'failed'] as const;
export type RecordingStatus = (typeof RECORDING_STATUS)[number];
