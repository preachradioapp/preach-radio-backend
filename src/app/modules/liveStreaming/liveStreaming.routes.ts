import express from 'express';
import auth from '../../middlewares/auth';
import validateRequest from '../../middlewares/validateRequest';
import { USER_ROLE } from '../user/user.constant';
import liveStreamingController from './liveStreaming.controller';
import liveStreamingValidations from './liveStreaming.validation';

const router = express.Router();

router.post(
    '/create-streaming-room',
    auth(USER_ROLE.creator, USER_ROLE.admin, USER_ROLE.superAdmin),
    liveStreamingController.createStreamingRoom
);
router.post(
    '/get-join-token',
    auth(USER_ROLE.creator, USER_ROLE.user),
    liveStreamingController.getJoinToken
);
router.get(
    '/get-my-live-room',
    auth(USER_ROLE.creator, USER_ROLE.admin, USER_ROLE.superAdmin),
    liveStreamingController.getMyLiveRoom
);

router.post(
    '/invite-user',
    auth(USER_ROLE.creator),
    validateRequest(liveStreamingValidations.inviteUserValidationSchema),
    liveStreamingController.inviteUser
);
const studioOwner = auth(USER_ROLE.creator, USER_ROLE.admin, USER_ROLE.superAdmin);

// Studio: live state verified with 100ms (rejoin window, viewers, recording).
router.get('/status', studioOwner, liveStreamingController.getStudioStatus);
// Title / description / cover of the next (or current) broadcast.
router.patch(
    '/details',
    studioOwner,
    validateRequest(liveStreamingValidations.studioDetailsSchema),
    liveStreamingController.updateStudioDetails
);
// End the broadcast for everyone.
router.post('/end', studioOwner, liveStreamingController.endBroadcast);
// Older clients: same as /end (was an unauthenticated stub).
router.post('/end-live/:id', studioOwner, liveStreamingController.endBroadcast);

export const liveStreamingRoutes = router;
