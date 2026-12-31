import type { ActivityItem } from '@/lib/expenses';

/**
 * Which row controls an activity entry offers.
 *
 * Settling is ledger work, not group activity: an archived group pauses new
 * expenses and invites but its debt must still be payable. So `readOnly` and
 * `groupArchived` hide only the non-settlement controls (the edit/delete menu
 * and the reminder link) and never the settle buttons.
 */
export type ActivityRowActions = {
  settle: boolean;
  markUnpaid: boolean;
  markReceived: boolean;
  remind: boolean;
  manage: boolean;
};

export function activityRowActions(item: ActivityItem, readOnly = false): ActivityRowActions {
  // Group expenses are history only: settling happens on the group plan, never
  // per share. The edit/delete menu remains unless the group is archived.
  if (item.groupId !== null) {
    return {
      settle: false,
      markUnpaid: false,
      markReceived: false,
      remind: false,
      manage: !readOnly && !item.groupArchived && item.involved,
    };
  }

  return {
    settle: !item.isPayer && item.unsettled && item.myShare.gt(0),
    markUnpaid: !item.isPayer && !item.unsettled && item.hasSettled,
    markReceived: item.isPayer && item.unsettled && item.borrowerId !== null,
    remind: !readOnly && item.isPayer && item.unsettled && item.borrowerId === null,
    manage: !readOnly && !item.groupArchived,
  };
}

export function hasActivityRowActions(actions: ActivityRowActions): boolean {
  return (
    actions.settle || actions.markUnpaid || actions.markReceived || actions.remind || actions.manage
  );
}
