import httpStatus from 'http-status';
import QueryBuilder from '../../builder/QueryBuilder';
import AppError from '../../error/appError';
import { createCacheKey } from '../../helper/createCacheKey';
import redis from '../../utilities/redisClient';
import { User } from '../user/user.model';
import { ICreator } from './creator.interface';
import Creator from './creator.model';
import podcastService from '../podcast/podcast.service';
import playlistService from '../playlist/playlist.service';
import { emitAppEvent } from '../../events/appEvents';
import { pickProfileUpdate } from '../../helper/pickProfileUpdate';
import { escapeRegex } from '../../helper/sanitizeQuery';
import { publicStreamRoom } from '../../helper/publicStreamRoom';
import { Types } from 'mongoose';
import Podcast from '../podcast/podcast.model';
import { USER_ROLE } from '../user/user.constant';
import deviceService from '../device/device.service';
import notificationService from '../notification/notification.services';

const updateCreatorProfile = async (id: string, body: Partial<ICreator>) => {
    const creator = await Creator.findById(id);
    if (!creator) {
        throw new AppError(httpStatus.NOT_FOUND, 'Creator profile not found');
    }
    // Never `isApproved`, `email`, `user`… (a creator could otherwise approve themselves).
    const payload = pickProfileUpdate(body as Record<string, unknown>, ['donationLink']);

    const result = await Creator.findByIdAndUpdate(id, { $set: payload }, {
        new: true,
        runValidators: true,
    });

    return result;
};

/** What anyone signed in may see of a creator (no email, phone, birthday or exact location). */
const PUBLIC_CREATOR_FIELDS = '_id name profile_image profile_cover address donationLink isApproved createdAt';

/**
 * A creator's profile + content stats. Admins and the creator themselves get the full document;
 * everyone else gets the public fields, and only for approved creators (404 otherwise).
 */
const getSingleCreator = async (id: string, viewer?: { profileId?: string; role?: string }) => {
    if (!Types.ObjectId.isValid(id)) {
        throw new AppError(httpStatus.NOT_FOUND, 'Creator not found');
    }
    const privileged =
        viewer?.role === USER_ROLE.superAdmin ||
        viewer?.role === USER_ROLE.admin ||
        String(viewer?.profileId) === String(id);

    const creator = await Creator.findById(id)
        .select(privileged ? '' : PUBLIC_CREATOR_FIELDS)
        .lean();
    if (!creator || (!privileged && !creator.isApproved)) {
        throw new AppError(httpStatus.NOT_FOUND, 'Creator not found');
    }

    // Hidden podcasts are excluded by the model's aggregate hook.
    const [stats] = await Podcast.aggregate([
        { $match: { creator: new Types.ObjectId(id) } },
        {
            $group: {
                _id: null,
                totalViews: { $sum: { $ifNull: ['$totalView', 0] } },
                clips: { $sum: { $cond: [{ $eq: ['$type', 'clip'] }, 1, 0] } },
                total: { $sum: 1 },
            },
        },
    ]);
    return {
        ...creator,
        stats: {
            totalViews: stats?.totalViews ?? 0,
            clips: stats?.clips ?? 0,
            episodes: (stats?.total ?? 0) - (stats?.clips ?? 0),
        },
    };
};

const getAllCreators = async (query: Record<string, unknown>) => {
    const cacheKey = `all-creators:${createCacheKey(query)}`;
    const cachedData = await redis.get(cacheKey);
    if (cachedData) {
        // Cache hit - parse and return
        return JSON.parse(cachedData);
    }
    const resultQuery = new QueryBuilder(
        Creator.find().populate('user', 'isBlocked'),
        query
    )
        .search(['name', 'email'])
        .fields()
        .filter()
        .paginate()
        .sort();

    const result = await resultQuery.modelQuery;
    const meta = await resultQuery.countTotal();
    const dataToCache = { meta, result };
    await redis.set(cacheKey, JSON.stringify(dataToCache), 'EX', 60 * 10);
    return {
        meta,
        result,
    };
};

// const getTopCreators = async (query: Record<string, unknown>) => {
//     const page = parseInt(query.page as string) || 1;
//     const limit = parseInt(query.limit as string) || 10;
//     const skip = (page - 1) * limit;

//     const cacheKey = createCacheKey(query) || `top-creators:${page}-${limit}`;

//     // 1. Try to get cached data from Redis
//     const cachedData = await redis.get(cacheKey);
//     if (cachedData) {
//         // Cache hit - parse and return
//         return JSON.parse(cachedData);
//     }

//     const topCreators = await Podcast.aggregate([
//         {
//             $group: {
//                 _id: '$creator',
//                 totalViews: { $sum: '$totalView' },
//             },
//         },
//         { $sort: { totalViews: -1 } },
//         { $limit: 10 },
//         {
//             $lookup: {
//                 from: 'creators',
//                 localField: '_id',
//                 foreignField: '_id',
//                 as: 'creatorInfo',
//             },
//         },
//         { $unwind: '$creatorInfo' },
//         {
//             $lookup: {
//                 from: 'podcasts',
//                 localField: '_id',
//                 foreignField: 'creator',
//                 as: 'creatorPodcasts',
//             },
//         },
//         {
//             $addFields: {
//                 latestPodcast: {
//                     $arrayElemAt: [
//                         {
//                             $sortArray: {
//                                 input: '$creatorPodcasts',
//                                 sortBy: { createdAt: -1 },
//                             },
//                         }, // Sort podcasts by createdAt descending
//                         0, // Take the first element (most recent podcast)
//                     ],
//                 },
//             },
//         },
//         {
//             $project: {
//                 _id: 0,
//                 creatorId: '$_id',
//                 totalViews: 1,
//                 name: '$creatorInfo.name',
//                 email: '$creatorInfo.email',
//                 profile_image: '$creatorInfo.profile_image',
//                 profile_cover: '$creatorInfo.profile_cover',
//                 phone: '$creatorInfo.phone',
//                 location: '$creatorInfo.location',
//                 donationLink: '$creatorInfo.donationLink',
//                 randomPodcast: {
//                     title: '$randomPodcast.title',
//                     description: '$randomPodcast.description',
//                     podcast_url: '$randomPodcast.podcast_url',
//                     coverImage: '$randomPodcast.coverImage',
//                 },
//             },
//         },
//         {
//             $facet: {
//                 result: [{ $skip: skip }, { $limit: limit }],
//                 totalCount: [{ $count: 'total' }],
//             },
//         },
//     ]);

//     const result = topCreators[0]?.result || [];
//     const total = topCreators[0]?.totalCount[0]?.total || 0;
//     const totalPage = Math.ceil(total / limit);

//     const meta = {
//         page,
//         limit,
//         total,
//         totalPage,
//     };

//     const dataToCache = { meta, result };

//     // 3. Store result in Redis cache with TTL
//     await redis.set(cacheKey, JSON.stringify(dataToCache), 'EX', 60 * 60);

//     return {
//         meta,
//         result,
//     };
// };

// const getTopCreators = async (query: Record<string, unknown>) => {
//     const page = parseInt(query.page as string) || 1;
//     const limit = parseInt(query.limit as string) || 10;
//     const skip = (page - 1) * limit;

//     const topCreators = await Podcast.aggregate([
//         {
//             $group: {
//                 _id: '$creator',
//                 totalViews: { $sum: '$totalView' },
//             },
//         },
//         { $sort: { totalViews: -1 } },
//         { $limit: 10 },
//         {
//             $lookup: {
//                 from: 'creators',
//                 localField: '_id',
//                 foreignField: '_id',
//                 as: 'creatorInfo',
//             },
//         },
//         { $unwind: '$creatorInfo' },
//         {
//             $lookup: {
//                 from: 'podcasts',
//                 localField: '_id',
//                 foreignField: 'creator',
//                 as: 'creatorPodcasts',
//             },
//         },
//         {
//             $addFields: {
//                 latestPodcast: {
//                     $arrayElemAt: [
//                         {
//                             $sortArray: {
//                                 input: '$creatorPodcasts',
//                                 sortBy: { createdAt: -1 },
//                             },
//                         }, // Sort podcasts by createdAt descending
//                         0, // Take the first element (most recent podcast)
//                     ],
//                 },
//             },
//         },
//         {
//             $project: {
//                 _id: 0,
//                 creatorId: '$_id',
//                 totalViews: 1,
//                 name: '$creatorInfo.name',
//                 email: '$creatorInfo.email',
//                 profile_image: '$creatorInfo.profile_image',
//                 profile_cover: '$creatorInfo.profile_cover',
//                 phone: '$creatorInfo.phone',
//                 location: '$creatorInfo.location',
//                 donationLink: '$creatorInfo.donationLink',
//                 randomPodcast: {
//                     title: '$randomPodcast.title',
//                     description: '$randomPodcast.description',
//                     podcast_url: '$randomPodcast.podcast_url',
//                     coverImage: '$randomPodcast.coverImage',
//                 },
//             },
//         },
//         {
//             $facet: {
//                 result: [{ $skip: skip }, { $limit: limit }],
//                 totalCount: [{ $count: 'total' }],
//             },
//         },
//     ]);

//     const result = topCreators[0]?.result || [];
//     const total = topCreators[0]?.totalCount[0]?.total || 0;
//     const totalPage = Math.ceil(total / limit);

//     const meta = {
//         page,
//         limit,
//         total,
//         totalPage,
//     };

//     return {
//         meta,
//         result,
//     };
// };

/**
 * Public creator directory ("Top Favorites", search): approved creators whose account is not blocked
 * or deleted, live ones first, then the most viewed. `?searchTerm=` matches the name literally
 * (case-insensitive). Only public fields are returned, and the stream room carries viewer codes only
 * (never the host code).
 */
const getTopCreators = async (query: Record<string, unknown>) => {
    const page = Math.max(parseInt(query.page as string) || 1, 1);
    const limit = Math.min(Math.max(parseInt(query.limit as string) || 10, 1), 50);
    const skip = (page - 1) * limit;
    const rawTerm = Array.isArray(query.searchTerm) ? query.searchTerm[0] : query.searchTerm;
    // Cut before escaping so a cut can never split an escape sequence.
    const searchTerm = escapeRegex(String(rawTerm ?? '').trim().slice(0, 100));

    const match: Record<string, unknown> = { isApproved: true };
    if (searchTerm) match.name = { $regex: searchTerm, $options: 'i' };

    const [data] = await Creator.aggregate([
        { $match: match },
        {
            $lookup: {
                from: 'users',
                let: { userId: '$user' },
                pipeline: [
                    { $match: { $expr: { $eq: ['$_id', '$$userId'] } } },
                    { $project: { isBlocked: 1, isDeleted: 1 } },
                ],
                as: 'account',
            },
        },
        { $match: { 'account.isBlocked': { $ne: true }, 'account.isDeleted': { $ne: true } } },
        {
            $lookup: {
                from: 'livesessions',
                let: { creatorId: '$_id' },
                pipeline: [
                    { $match: { $expr: { $and: [{ $eq: ['$creator', '$$creatorId'] }, { $eq: ['$status', 'active'] }] } } },
                    { $sort: { createdAt: -1 } },
                    { $limit: 1 },
                ],
                as: 'liveSession',
            },
        },
        {
            $lookup: {
                from: 'podcasts',
                let: { creatorId: '$_id' },
                pipeline: [
                    { $match: { $expr: { $eq: ['$creator', '$$creatorId'] } } },
                    {
                        $group: {
                            _id: null,
                            totalViews: { $sum: { $ifNull: ['$totalView', 0] } },
                            total: { $sum: 1 },
                        },
                    },
                ],
                as: 'stats',
            },
        },
        {
            $addFields: {
                isLive: { $gt: [{ $size: '$liveSession' }, 0] },
                liveSession: { $arrayElemAt: ['$liveSession', 0] },
                totalViews: { $ifNull: [{ $arrayElemAt: ['$stats.totalViews', 0] }, 0] },
                totalPodcasts: { $ifNull: [{ $arrayElemAt: ['$stats.total', 0] }, 0] },
            },
        },
        // Live first, then most viewed; `_id` keeps pages stable when values tie.
        { $sort: { isLive: -1, totalViews: -1, _id: 1 } },
        {
            $facet: {
                result: [
                    { $skip: skip },
                    { $limit: limit },
                    {
                        $lookup: {
                            from: 'streamrooms',
                            localField: 'liveSession.streamRoom',
                            foreignField: '_id',
                            as: 'streamRoom',
                        },
                    },
                    { $unwind: { path: '$streamRoom', preserveNullAndEmptyArrays: true } },
                    {
                        $lookup: {
                            from: 'podcasts',
                            let: { creatorId: '$_id' },
                            pipeline: [
                                { $match: { $expr: { $eq: ['$creator', '$$creatorId'] } } },
                                { $sort: { createdAt: -1 } },
                                { $limit: 1 },
                                { $project: { title: 1, description: 1, podcast_url: 1, hlsUrl: 1, coverImage: 1 } },
                            ],
                            as: 'latestPodcast',
                        },
                    },
                    {
                        $project: {
                            _id: 0,
                            creatorId: '$_id',
                            name: 1,
                            profile_image: 1,
                            profile_cover: 1,
                            address: 1,
                            donationLink: 1,
                            isLive: 1,
                            totalViews: 1,
                            totalPodcasts: 1,
                            liveSession: {
                                session_id: '$liveSession.session_id',
                                name: '$liveSession.name',
                                description: '$liveSession.description',
                                coverImage: '$liveSession.coverImage',
                                session_started_at: '$liveSession.session_started_at',
                                duration: '$liveSession.duration',
                            },
                            streamRoom: 1,
                            latestPodcast: { $arrayElemAt: ['$latestPodcast', 0] },
                        },
                    },
                ],
                totalCount: [{ $count: 'total' }],
            },
        },
    ]);

    type Row = { isLive?: boolean; liveSession?: unknown; streamRoom?: Parameters<typeof publicStreamRoom>[0]; latestPodcast?: unknown };
    const result = (data?.result ?? []).map((c: Row) => ({
        ...c,
        liveSession: c.isLive ? c.liveSession : null,
        streamRoom: publicStreamRoom(c.streamRoom),
        latestPodcast: c.latestPodcast ?? null,
    }));
    const total = data?.totalCount?.[0]?.total ?? 0;

    return { meta: { page, limit, total, totalPage: Math.ceil(total / limit) }, result };
};
const approveRejectCreator = async (
    id: string,
    rawIsApproved: boolean | string
) => {
    const creator = await Creator.findById(id);
    if (!creator) {
        throw new AppError(httpStatus.NOT_FOUND, 'Creator not found');
    }
    // Accept only real booleans (or their exact string forms): a truthy check
    // would treat the string "false" as an approval.
    const isApproved =
        rawIsApproved === true || rawIsApproved === 'true'
            ? true
            : rawIsApproved === false || rawIsApproved === 'false'
              ? false
              : undefined;
    if (isApproved === true) {
        const result = await Creator.findByIdAndUpdate(
            id,
            { isApproved: true },
            { new: true, runValidators: true }
        );
        // Only on the change, not when an approved creator is "approved" again.
        if (result && !creator.isApproved) emitAppEvent('creator.approved', { creatorId: String(id) });
        return result;
    } else if (isApproved === false) {
        // Rejection deletes the account, so it must take the creator's content too.
        await podcastService.deleteAllPodcastsOfCreator(id);
        await playlistService.deletePlaylistsOfUser(String(id));
        await deviceService.deleteDevicesOfUser(String(id));
        await notificationService.deleteNotificationsOfUser(String(id));
        await Creator.findByIdAndDelete(id);
        await User.deleteOne({ _id: creator.user });
        return null;
    } else {
        throw new AppError(
            httpStatus.BAD_REQUEST,
            'Invalid approval status, you need to pass true or false'
        );
    }
};

const CreatorService = {
    updateCreatorProfile,
    getSingleCreator,
    getAllCreators,
    approveRejectCreator,
    getTopCreators,
};

export default CreatorService;
