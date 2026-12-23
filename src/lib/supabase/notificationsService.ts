/**
 * Whalecy — Persistent Multi-Tenant Notifications Supabase Service
 */

import type { ActiveView, NotificationCategory, NotificationItem, NotificationPriority } from '../../types';
import { getSupabase, handleSchemaTableError, isTableMarkedUnavailable } from './core';

function mapNotificationRow(row: any): NotificationItem {
  return {
    id: String(row.id),
    organizationId: String(row.organization_id),
    userProfileId: row.user_profile_id || null,
    category: (row.category || 'SYSTEM') as NotificationCategory,
    priority: (row.priority || 'NORMAL') as NotificationPriority,
    title: String(row.title || ''),
    message: String(row.message || ''),
    sourceName: String(row.source_name || 'Whalecy System'),
    relatedDocType: row.related_doc_type || null,
    relatedDocId: row.related_doc_id || null,
    relatedDocNumber: row.related_doc_number || null,
    targetView: (row.target_view || null) as ActiveView | null,
    metadata: row.metadata || {},
    isRead: Boolean(row.is_read),
    readAt: row.read_at || null,
    isArchived: Boolean(row.is_archived),
    archivedAt: row.archived_at || null,
    createdAt: row.created_at || new Date().toISOString(),
  };
}

export async function fetchNotificationsFromSupabase(
  organizationId: string,
  userProfileId?: string
): Promise<{ success: boolean; notifications: NotificationItem[]; error?: string }> {
  const supabase = getSupabase();
  if (!supabase || !organizationId || isTableMarkedUnavailable('notifications')) {
    return { success: false, notifications: [] };
  }

  try {
    let q = supabase
      .from('notifications')
      .select(
        'id, organization_id, user_profile_id, category, priority, title, message, source_name, related_doc_type, related_doc_id, related_doc_number, target_view, metadata, is_read, read_at, is_archived, archived_at, created_at'
      )
      .eq('organization_id', organizationId)
      .eq('is_deleted', false)
      .order('created_at', { ascending: false })
      .limit(200);

    if (userProfileId) {
      q = q.or(`user_profile_id.is.null,user_profile_id.eq.${userProfileId}`);
    }

    const { data, error } = await q;
    if (error) {
      handleSchemaTableError('notifications', error);
      return { success: false, notifications: [], error: error.message };
    }

    return { success: true, notifications: (data || []).map(mapNotificationRow) };
  } catch (err: any) {
    return { success: false, notifications: [], error: err?.message || 'Failed to load notifications.' };
  }
}

export async function createNotificationInSupabase(
  item: NotificationItem
): Promise<{ success: boolean; notification?: NotificationItem; error?: string }> {
  const supabase = getSupabase();
  if (!supabase || !item.organizationId || isTableMarkedUnavailable('notifications')) {
    return { success: false };
  }

  try {
    const { data, error } = await supabase
      .from('notifications')
      .insert({
        id: item.id,
        organization_id: item.organizationId,
        user_profile_id: item.userProfileId || null,
        category: item.category,
        priority: item.priority,
        title: item.title,
        message: item.message,
        source_name: item.sourceName,
        related_doc_type: item.relatedDocType || null,
        related_doc_id: item.relatedDocId || null,
        related_doc_number: item.relatedDocNumber || null,
        target_view: item.targetView || null,
        metadata: item.metadata || {},
        is_read: item.isRead,
        read_at: item.readAt || null,
        is_archived: item.isArchived,
        archived_at: item.archivedAt || null,
        created_at: item.createdAt,
      })
      .select(
        'id, organization_id, user_profile_id, category, priority, title, message, source_name, related_doc_type, related_doc_id, related_doc_number, target_view, metadata, is_read, read_at, is_archived, archived_at, created_at'
      )
      .single();

    if (error) {
      handleSchemaTableError('notifications', error);
      return { success: false, error: error.message };
    }
    return { success: true, notification: mapNotificationRow(data) };
  } catch (err: any) {
    return { success: false, error: err?.message };
  }
}

export async function updateNotificationStateInSupabase(
  id: string,
  organizationId: string,
  patch: Partial<{ isRead: boolean; isArchived: boolean; isDeleted: boolean }>
): Promise<{ success: boolean; error?: string }> {
  const supabase = getSupabase();
  if (!supabase || !id || !organizationId || isTableMarkedUnavailable('notifications')) {
    return { success: false };
  }

  try {
    const now = new Date().toISOString();
    const updateBody: Record<string, any> = {};
    if (typeof patch.isRead === 'boolean') {
      updateBody.is_read = patch.isRead;
      updateBody.read_at = patch.isRead ? now : null;
    }
    if (typeof patch.isArchived === 'boolean') {
      updateBody.is_archived = patch.isArchived;
      updateBody.archived_at = patch.isArchived ? now : null;
    }
    if (typeof patch.isDeleted === 'boolean') {
      updateBody.is_deleted = patch.isDeleted;
      updateBody.deleted_at = patch.isDeleted ? now : null;
    }

    const { error } = await supabase
      .from('notifications')
      .update(updateBody)
      .eq('id', id)
      .eq('organization_id', organizationId);

    if (error) {
      return { success: false, error: error.message };
    }
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message };
  }
}
