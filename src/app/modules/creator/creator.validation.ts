import { z } from 'zod';

const updateCreatorValidationSchema = z.object({
    body: z.object({
        name: z.string().trim().min(1, 'Name is required').max(100).optional(),
        phone: z.string().max(30).optional(),
        address: z.string().max(200).optional(),
        gender: z.enum(['Male', 'Female', 'Other']).optional(),
        dateOfBirth: z.string().optional(),
        profile_image: z.string().url().max(500).optional(),
        profile_cover: z.string().url().max(500).optional(),
        donationLink: z.union([z.string().url().max(500), z.literal('')]).optional(),
    }),
});

const creatorValidation = {
    updateCreatorValidationSchema,
};

export default creatorValidation;
