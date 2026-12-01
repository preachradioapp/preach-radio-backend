import { Types } from 'mongoose';
import { ENUM_LIVE_STREAM_STATUS } from './liveStreaming.enum';
export interface IStreamRoom {
    creator: Types.ObjectId;
    station: Types.ObjectId;
    name: string;
    description: string;
    template_id: string;
    room_id: string;
    status: (typeof ENUM_LIVE_STREAM_STATUS)[keyof typeof ENUM_LIVE_STREAM_STATUS];
    startTime?: Date;
    endTime?: Date;
    roomCodes: IRoomCode[];
    nextTitle?: string;
    nextDescription?: string;
    nextCover?: string;
    recordings: IRecording[];
}
export interface IRecording {
    session_id: string;
    started_at?: Date;
    ended_at?: Date;
    duration?: number; // in seconds
    url: string;
}

export interface IRoomCode {
    id: string;
    code: string;
    room_id: string;
    role: string;
    enabled: boolean;
    created_at: string;
    updated_at: string;
}
