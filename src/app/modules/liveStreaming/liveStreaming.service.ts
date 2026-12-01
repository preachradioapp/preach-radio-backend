/* eslint-disable @typescript-eslint/no-explicit-any */
/* eslint-disable no-undef */
import httpStatus from 'http-status';
import jwt, { JwtPayload } from 'jsonwebtoken';
import { v4 as uuidv4 } from 'uuid';
import config from '../../config';
import { HMS_ENDPOINT } from '../../constant';
import AppError from '../../error/appError';
import { getMgmToken } from '../../utilities/getMgmToken';
import { getRoomCodes } from '../../utilities/hmsApi';
import { ENUM_LIVE_SESSION } from '../liveSession/liveSession.enum';
import LiveSession from '../liveSession/liveSession.model';
import { emitAppEvent } from '../../events/appEvents';
import { Station } from '../station/station.model';
import { USER_ROLE } from '../user/user.constant';
import { ENUM_LIVE_STREAM_STATUS } from './liveStreaming.enum';
import {
    createRoomCodesForAllRoles,
    generateRoomName,
} from './liveStreaming.helpers';
import { StreamRoom } from './liveStreaming.model';

const createStreamingRoom = async (userData: JwtPayload) => {
    const liveRoom = await StreamRoom.findOne({
        host: userData.profileId,
    });

    if (liveRoom) {
        throw new AppError(httpStatus.NOT_FOUND, 'You already created a room');
    }

    const name = generateRoomName();
    const response = await fetch(`${HMS_ENDPOINT}/rooms`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${getMgmToken()}`,
        },
        body: JSON.stringify({
            name,
            template_id: config.hms.template_id,
        }),
    });
    const roomData = await response.json();
    const roomCodes = await createRoomCodesForAllRoles(roomData.id);
    if (userData.role == USER_ROLE.creator) {
        await StreamRoom.create({
            creator: userData.profileId,
            name,
            template_id: config.hms.template_id,
            room_id: roomData.id,
            status: ENUM_LIVE_STREAM_STATUS.live,
            roomCodes,
        });
    } else {
        const station = await Station.findOne();
        await StreamRoom.create({
            station: station?._id,
            name,
            template_id: config.hms.template_id,
            room_id: roomData.id,
            status: ENUM_LIVE_STREAM_STATUS.live,
            roomCodes,
        });
    }

    return { roomData, roomCodes };
};

const getJoinToken = (payload: {
    user_id: string;
    role: string;
    room_id: string;
}) => {
    if (!config.hms.hms_secret || !config.hms.hms_access_key) {
        throw new Error('HMS access key or secret is missing in config');
    }

    const tokenPayload = {
        access_key: config.hms.hms_access_key,
        room_id: payload.room_id,
        user_id: payload.user_id,
        role: payload.role, // e.g. "host" | "guest"
        type: 'app',
        version: 2,
        jti: uuidv4(),
    };

    const token = jwt.sign(tokenPayload, config.hms.hms_secret as string, {
        algorithm: 'HS256',
        expiresIn: '24h',
    });

    return token;
};

const inviteUser = async (
    profileId: string,
    payload: { invitedUserId: string; role: string; room_id: string }
) => {
    const room = await StreamRoom.findOne({
        room_id: payload.room_id,
        host: profileId,
    });
    if (!room) {
        throw new AppError(httpStatus.NOT_FOUND, 'Room not found');
    }

    const token = await getJoinToken({
        user_id: payload.invitedUserId,
        role: payload.role,
        room_id: payload.room_id,
    });

    emitAppEvent('live.invited', {
        roomId: room.room_id,
        roomName: room.name,
        invitedProfileId: String(payload.invitedUserId),
    });

    return token;
};

const getMyLiveRoom = async (userData: JwtPayload) => {
    let room: any;
    if (userData.role === USER_ROLE.creator) {
        room = await StreamRoom.findOne({
            creator: userData.profileId,
        });
    } else {
        const station = await Station.findOne();
        room = await StreamRoom.findOne({
            station: station?._id,
        });
    }
    if (!room) return null;

    // Are the room's codes still valid on 100ms?
    //  - can't ask (network / 5xx / auth): keep using this room and its stored codes. Never
    //    replace a room because of a transient error — a live broadcast would be cut off.
    //  - codes exist: use them.
    //  - none (room gone / disabled): fall through and create a fresh room.
    const codes = await getRoomCodes(room.room_id);
    const isActive = await LiveSession.exists({
        streamRoom: room._id,
        status: ENUM_LIVE_SESSION.ACTIVE,
    });
    if (codes === null) {
        return { ...room.toObject(), isActive: !!isActive };
    }
    const activeCodes = codes.filter((c: any) => c.enabled === true);
    if (activeCodes.length > 0) {
        // Keep the stored copy current (the studio status reads it).
        await StreamRoom.updateOne({ _id: room._id }, { $set: { roomCodes: activeCodes } });
        return {
            ...room.toObject(),
            roomCodes: activeCodes,
            isActive: !!isActive,
        };
    }
    if (isActive) {
        // Don't swap the room under a running broadcast.
        return { ...room.toObject(), isActive: true };
    }

    const name = generateRoomName();
    const newRoomRes = await fetch(`${HMS_ENDPOINT}/rooms`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${getMgmToken()}`,
        },
        body: JSON.stringify({
            name,
            template_id: config.hms.template_id,
        }),
    });
    const newRoomData = await newRoomRes.json().catch(() => null);
    if (!newRoomRes.ok || !newRoomData?.id) {
        throw new AppError(httpStatus.BAD_GATEWAY, 'Couldn’t prepare the live room. Please try again.');
    }

    // Generate codes for new room
    const freshRoomCodes = await createRoomCodesForAllRoles(newRoomData.id);

    // Update DB with new room details
    await StreamRoom.findByIdAndUpdate(room._id, {
        room_id: newRoomData.id,
        name,
        roomCodes: freshRoomCodes,
        status: ENUM_LIVE_STREAM_STATUS.ended,
    });

    return {
        ...room.toObject(),
        room_id: newRoomData.id,
        roomCodes: freshRoomCodes,
        isActive: false,
    };
};
const LiveStreamingServices = {
    createStreamingRoom,
    getJoinToken,
    inviteUser,
    getMyLiveRoom,
};
export default LiveStreamingServices;
