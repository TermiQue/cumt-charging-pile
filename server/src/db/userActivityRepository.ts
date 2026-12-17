import { LocalActivitySyncInput } from '../types';
import { ActivityStateSnapshot, ActivityStoreBase } from './activityStoreBase';

/**
 * 登录用户个性化状态仓储（复用统一活动仓储基类）
 */
class UserActivityRepository extends ActivityStoreBase<number> {
  constructor() {
    super({
      ownerCol: 'user_id',
      pinsTable: 'user_pinned_piles',
      historyTable: 'user_search_history',
      statsTable: 'user_pile_stats',
    });
  }

  getUserStateSnapshot(userId: number): Promise<ActivityStateSnapshot> {
    return this.getStateSnapshot(userId);
  }

  async syncLocalActivityToCloud(
    userId: number,
    input: LocalActivitySyncInput
  ): Promise<ActivityStateSnapshot> {
    await this.mergeActivityBatch(userId, input);
    return this.getUserStateSnapshot(userId);
  }
}

export const userActivityRepository = new UserActivityRepository();
