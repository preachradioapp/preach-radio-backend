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

describe('top creators (public directory)', () => {
    it('lists approved, unblocked creators live-first then by views, with public fields and viewer codes only', async () => {
        const db = mongoose.connection;
        await Promise.all(['creators', 'users', 'podcasts', 'livesessions', 'streamrooms'].map((c) => db.collection(c).deleteMany({})));
        const mk = async (name: string, extra: Record<string, unknown> = {}) => {
            const user = new mongoose.Types.ObjectId();
            await db.collection('users').insertOne({ _id: user, isBlocked: false, isDeleted: false, ...((extra.account as object) ?? {}) });
            return Creator.create({ user, name, email: `${name}@x.com`, phone: '+1', location: { type: 'Point', coordinates: [1, 2] }, isApproved: extra.isApproved ?? true });
        };
        const popular = await mk('Popular Pastor');
        const live = await mk('Live Preacher');
        await mk('Pending', { isApproved: false });
        await mk('Blocked', { account: { isBlocked: true } });
        await db.collection('podcasts').insertMany([
            { creator: popular._id, totalView: 90, createdAt: new Date() },
            { creator: popular._id, totalView: 10, createdAt: new Date() },
            { creator: live._id, totalView: 5, createdAt: new Date() },
        ]);
        const room = new mongoose.Types.ObjectId();
        await db.collection('streamrooms').insertOne({
            _id: room,
            room_id: 'r1',
            name: 'Room',
            roomCodes: [
                { role: 'host', code: 'HOST-SECRET', enabled: true },
                { role: 'participants', code: 'VIEW-1', enabled: true },
            ],
        });
        await db.collection('livesessions').insertOne({ creator: live._id, status: 'active', streamRoom: room, name: 'Sunday', createdAt: new Date() });

        const { meta, result } = await creatorService.getTopCreators({});
        assert.equal(meta.total, 2);
        assert.deepEqual(result.map((c: any) => c.name), ['Live Preacher', 'Popular Pastor']);
        const [first, second] = result;
        assert.equal(first.isLive, true);
        assert.deepEqual(first.streamRoom.roomCodes, [{ role: 'participants', code: 'VIEW-1', enabled: true }]);
        assert.ok(!JSON.stringify(result).includes('HOST-SECRET'));
        assert.equal(second.totalViews, 100);
        assert.equal(second.totalPodcasts, 2);
        assert.equal(second.streamRoom, null);
        for (const c of result) {
            assert.equal(c.email, undefined);
            assert.equal(c.phone, undefined);
            assert.equal(c.location, undefined);
        }

        const search = await creatorService.getTopCreators({ searchTerm: 'pop' });
        assert.deepEqual(search.result.map((c: any) => c.name), ['Popular Pastor']);
        // Regex characters are matched literally (no injection / invalid pattern).
        const odd = await creatorService.getTopCreators({ searchTerm: '(.*' });
        assert.equal(odd.meta.total, 0);
        const capped = await creatorService.getTopCreators({ limit: '1000' });
        assert.equal(capped.meta.limit, 50);
    });
});
