/**
 * Profile fields a user may change themselves. Everything else (email, the linked user,
 * a creator's approval…) is server-controlled; `validateRequest` validates but does not
 * strip the body, so the services copy only these.
 */
export const PROFILE_EDITABLE_FIELDS = [
    'name',
    'phone',
    'address',
    'gender',
    'dateOfBirth',
    'location',
    'profile_image',
    'profile_cover',
] as const;

export const pickProfileUpdate = (
    payload: Record<string, unknown>,
    extra: readonly string[] = []
) => {
    const out: Record<string, unknown> = {};
    for (const key of [...PROFILE_EDITABLE_FIELDS, ...extra]) {
        if (payload[key] === undefined) continue;
        const value = payload[key];
        out[key] = typeof value === 'string' ? value.trim() : value;
    }
    return out;
};
