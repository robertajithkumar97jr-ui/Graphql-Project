import * as tasks from './tasks';
import type { AppSyncEvent, TaskStatus } from './types';
import { clampLimit, isStatus } from './validate';

/** Lambda #1 - read-only resolvers: getTask, listTasks. */
export const handler = async (event: AppSyncEvent) => {
  const args = event.arguments as { id?: string; status?: unknown; limit?: unknown };
  switch (event.info.fieldName) {
    case 'getTask':
      if (!args.id) throw new Error('id is required');
      return tasks.getTask(args.id);
    case 'listTasks': {
      const status: TaskStatus | undefined = isStatus(args.status) ? args.status : undefined;
      return tasks.listTasks(status, clampLimit(args.limit));
    }
    default:
      throw new Error(`Unsupported field: ${event.info.fieldName}`);
  }
};
