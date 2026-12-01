import { z } from 'zod';

export const createStreamingRoomValidationSchema = z.object({
    body: z.object({
        name: z.string({ required_error: 'Room name is required' }),
        description: z.string({ required_error: 'Description is required' }),
    }),
});

const inviteUserValidationSchema = z.object({
    body: z.object({
        invitedUserId: z.string({
            required_error: 'Invited user ID is required',
        }),
        role: z.string({ required_error: 'Role is required' }),
        room_id: z.string({ required_error: 'Room ID is required' }),
    }),
});

const studioDetailsSchema = z.object({
    body: z
        .object({
            title: z.string().trim().max(120).optional(),
            description: z.string().trim().max(500).optional(),
            coverImage: z.union([z.string().url().max(500), z.literal('')]).optional(),
        })
        .refine((b) => Object.keys(b).length > 0, { message: 'Nothing to update' }),
});

const LiveStreamingValidations = {
    createStreamingRoomValidationSchema,
    inviteUserValidationSchema,
    studioDetailsSchema,
};
export default LiveStreamingValidations;
