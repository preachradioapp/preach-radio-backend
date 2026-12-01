import httpStatus from 'http-status';
import catchAsync from '../../utilities/catchasync';
import sendResponse from '../../utilities/sendResponse';
import liveStreamingServices from './liveStreaming.service';
import { endStudioBroadcast, getStudioStatus as getStudio, updateStudioDetails as updateDetails } from '../liveSession/live.lifecycle';

const createStreamingRoom = catchAsync(async (req, res) => {
    const result = await liveStreamingServices.createStreamingRoom(req.user);
    sendResponse(res, {
        statusCode: httpStatus.OK,
        success: true,
        message: 'Streaming room created successfully',
        data: result,
    });
});

const getJoinToken = catchAsync(async (req, res) => {
    req.body.user_id = req.user.profileId;
    const result = await liveStreamingServices.getJoinToken(req.body);
    sendResponse(res, {
        statusCode: httpStatus.OK,
        success: true,
        message: 'Join token generated successfully',
        data: result,
    });
});

const inviteUser = catchAsync(async (req, res) => {
    const result = await liveStreamingServices.inviteUser(
        req.user.profileId,
        req.body
    );
    sendResponse(res, {
        statusCode: httpStatus.OK,
        success: true,
        message: 'User invited successfully',
        data: result,
    });
});
const getStudioStatus = catchAsync(async (req, res) => {
    const result = await getStudio(req.user);
    sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Studio status retrieved', data: result });
});

const updateStudioDetails = catchAsync(async (req, res) => {
    const result = await updateDetails(req.user, req.body);
    sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Broadcast details saved', data: result });
});

const endBroadcast = catchAsync(async (req, res) => {
    const result = await endStudioBroadcast(req.user);
    sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Broadcast ended', data: result });
});

const getMyLiveRoom = catchAsync(async (req, res) => {
    const result = await liveStreamingServices.getMyLiveRoom(req.user);
    sendResponse(res, {
        statusCode: httpStatus.OK,
        success: true,
        message: 'Your live room retrieved successfully',
        data: result,
    });
});

const LiveStreamingController = {
    createStreamingRoom,
    getJoinToken,
    inviteUser,
    getStudioStatus,
    updateStudioDetails,
    endBroadcast,
    getMyLiveRoom,
};
export default LiveStreamingController;
