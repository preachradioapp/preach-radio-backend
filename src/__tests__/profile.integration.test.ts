/* eslint-env node */
/* eslint-disable @typescript-eslint/no-var-requires, @typescript-eslint/no-explicit-any */
/** Profile updates copy only user-editable fields (no self-approval, no email change).   npm test */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const fakeRedis: any = { on: () => fakeRedis, get: async () => null, set: async () => 'OK', del: async () => 0, unlink: async () => 0, keys: async () => [], scanStream: () => (async function* () { yield []; })() };
const redisPath = require.resolve('../app/utilities/redisClient');
require.cache[redisPath] = { id: redisPath, filename: redisPath, loaded: true, exports: { __esModule: true, default: fakeRedis } } as any;

// bcrypt isn't used by these tests; stub it (its native binary may not match this machine).
const bcryptPath = require.resolve('bcrypt');
require.cache[bcryptPath] = { id: bcryptPath, filename: bcryptPath, loaded: true, exports: { hash: async () => 'x', compare: async () => true } } as any;

const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const Creator = require('../app/modules/creator/creator.model').default;
const NormalUser = require('../app/modules/normalUser/normalUser.model').default;
const creatorService = require('../app/modules/creator/creator.service').default;
const normalUserService = require('../app/modules/normalUser/normalUser.services').default;

let mongo: any;
before(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
});
after(async () => {
    await mongoose.disconnect();
    await mongo?.stop();
});

describe('profile update', () => {
    it('a creator cannot approve themselves or change email / linked user', async () => {
        const userId = new mongoose.Types.ObjectId();
        const c = await Creator.create({ user: userId, name: 'Grace', email: 'g@x.com', location: { type: 'Point', coordinates: [0, 0] } });
        const updated = await creatorService.updateCreatorProfile(String(c._id), {
            name: '  Pastor Grace ',
            isApproved: true,
            email: 'evil@x.com',
            user: new mongoose.Types.ObjectId(),
            donationLink: 'https://give.example.com',
        });
        assert.equal(updated.name, 'Pastor Grace');
        assert.equal(updated.isApproved, false);
        assert.equal(updated.email, 'g@x.com');
        assert.equal(String(updated.user), String(userId));
        assert.equal(updated.donationLink, 'https://give.example.com');
    });

    it('a listener can edit profile fields but not email / linked user', async () => {
        const userId = new mongoose.Types.ObjectId();
        const u = await NormalUser.create({ user: userId, name: 'Alice', email: 'a@x.com', gender: 'Other' });
        const updated = await normalUserService.updateUserProfile(String(u._id), {
            name: 'Alice K',
            phone: '+1 555',
            gender: 'Female',
            profile_image: 'https://cdn.example.com/a.jpg',
            email: 'evil@x.com',
            user: new mongoose.Types.ObjectId(),
        });
        assert.equal(updated.name, 'Alice K');
        assert.equal(updated.phone, '+1 555');
        assert.equal(updated.gender, 'Female');
        assert.equal(updated.profile_image, 'https://cdn.example.com/a.jpg');
        assert.equal(updated.email, 'a@x.com');
        assert.equal(String(updated.user), String(userId));
    });

    it('public creator profile hides private fields; unapproved creators are hidden from others', async () => {
        const c = await Creator.create({ user: new mongoose.Types.ObjectId(), name: 'Grace', email: 'g@x.com', phone: '+1 555', location: { type: 'Point', coordinates: [3, 6] }, isApproved: true });
        const pending = await Creator.create({ user: new mongoose.Types.ObjectId(), name: 'New', email: 'n@x.com', location: { type: 'Point', coordinates: [0, 0] } });
        const listener = { profileId: String(new mongoose.Types.ObjectId()), role: 'user' };

        const pub = await creatorService.getSingleCreator(String(c._id), listener);
        assert.equal(pub.name, 'Grace');
        assert.equal(pub.email, undefined);
        assert.equal(pub.phone, undefined);
        assert.equal(pub.location, undefined);
        assert.deepEqual(pub.stats, { totalViews: 0, clips: 0, episodes: 0 });

        await assert.rejects(creatorService.getSingleCreator(String(pending._id), listener), /not found/);
        const self = await creatorService.getSingleCreator(String(pending._id), { profileId: String(pending._id), role: 'creator' });
        assert.equal(self.email, 'n@x.com');
        const admin = await creatorService.getSingleCreator(String(c._id), { role: 'superAdmin' });
        assert.equal(admin.phone, '+1 555');
    });
});
