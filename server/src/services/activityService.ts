import { authRepository } from '../db/authRepository';
import { guestActivityRepository } from '../db/guestActivityRepository';
import { userActivityRepository } from '../db/userActivityRepository';
import { SessionActor } from '../middleware/authMiddleware';
import {
  CampusCode,
  CampusSearchHistory,
  UsageActionType,
  UserPreferences,
  UserPreferencesPatch,
} from '../types';

/**
 * 统一用户与访客个性化活动门面：
 * 按 SessionActor 路由到对应仓储，彻底消除路由层 10+ 处重复的 actor.kind 分支判断。
 */
class ActivityService {
  listPinnedSuids(actor: SessionActor): Promise<string[]> {
    return actor.kind === 'user'
      ? userActivityRepository.listPinnedSuids(actor.user.id)
      : guestActivityRepository.listPinnedSuids(actor.anonId);
  }

  pinPile(actor: SessionActor, suid: string): Promise<string[]> {
    return actor.kind === 'user'
      ? userActivityRepository.pinPile(actor.user.id, suid)
      : guestActivityRepository.pinPile(actor.anonId, suid);
  }

  unpinPile(actor: SessionActor, suid: string): Promise<string[]> {
    return actor.kind === 'user'
      ? userActivityRepository.unpinPile(actor.user.id, suid)
      : guestActivityRepository.unpinPile(actor.anonId, suid);
  }

  movePinnedPile(
    actor: SessionActor,
    suid: string,
    direction: 'up' | 'down'
  ): Promise<string[]> {
    return actor.kind === 'user'
      ? userActivityRepository.movePinnedPile(actor.user.id, suid, direction)
      : guestActivityRepository.movePinnedPile(actor.anonId, suid, direction);
  }

  getSearchHistory(actor: SessionActor): Promise<CampusSearchHistory> {
    return actor.kind === 'user'
      ? userActivityRepository.getSearchHistory(actor.user.id)
      : guestActivityRepository.getSearchHistory(actor.anonId);
  }

  addSearchHistory(
    actor: SessionActor,
    campus: CampusCode,
    keyword: string
  ): Promise<CampusSearchHistory> {
    return actor.kind === 'user'
      ? userActivityRepository.addSearchHistory(actor.user.id, campus, keyword)
      : guestActivityRepository.addSearchHistory(actor.anonId, campus, keyword);
  }

  removeSearchHistoryItem(
    actor: SessionActor,
    campus: CampusCode,
    keyword: string
  ): Promise<CampusSearchHistory> {
    return actor.kind === 'user'
      ? userActivityRepository.removeSearchHistoryItem(actor.user.id, campus, keyword)
      : guestActivityRepository.removeSearchHistoryItem(actor.anonId, campus, keyword);
  }

  clearSearchHistory(actor: SessionActor): Promise<void> {
    return actor.kind === 'user'
      ? userActivityRepository.clearSearchHistoryOnly(actor.user.id)
      : guestActivityRepository.clearSearchHistoryOnly(actor.anonId);
  }

  recordPileUsage(
    actor: SessionActor,
    suids: string[],
    action: UsageActionType
  ): Promise<Record<string, number>> {
    return actor.kind === 'user'
      ? userActivityRepository.recordPileUsage(actor.user.id, suids, action)
      : guestActivityRepository.recordPileUsage(actor.anonId, suids, action);
  }

  clearFrequencyStats(actor: SessionActor): Promise<void> {
    return actor.kind === 'user'
      ? userActivityRepository.clearFrequencyStatsOnly(actor.user.id)
      : guestActivityRepository.clearFrequencyStatsOnly(actor.anonId);
  }

  updatePreferences(
    actor: SessionActor,
    patch: UserPreferencesPatch
  ): Promise<UserPreferences> {
    return actor.kind === 'user'
      ? authRepository.updateUserPreferences(actor.user.id, patch)
      : guestActivityRepository.updateGuestPreferences(actor.anonId, patch);
  }
}

export const activityService = new ActivityService();
