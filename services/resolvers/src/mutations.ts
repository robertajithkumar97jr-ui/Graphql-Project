import * as tasks from './tasks';
import type { AppSyncEvent } from './types';
import { cleanDescription, cleanTitle, isStatus, ownerOf } from './validate';

interface CreateArgs {
  input: { title: unknown; description?: unknown };
}
interface UpdateArgs {
  input: { id: string; title?: unknown; description?: unknown; status?: unknown };
}

/** Lambda #2 - write resolvers: createTask, updateTask, deleteTask. */
export const handler = async (event: AppSyncEvent) => {
  const owner = ownerOf(event);
  switch (event.info.fieldName) {
    case 'createTask': {
      const { input } = event.arguments as unknown as CreateArgs;
      return tasks.createTask(cleanTitle(input.title), cleanDescription(input.description), owner);
    }
    case 'updateTask': {
      const { input } = event.arguments as unknown as UpdateArgs;
      if (input.status !== undefined && input.status !== null && !isStatus(input.status)) {
        throw new Error('invalid status');
      }
      return tasks.updateTask(input.id, owner, {
        title: input.title === undefined || input.title === null ? undefined : cleanTitle(input.title),
        description: input.description === undefined ? undefined : cleanDescription(input.description),
        status: input.status ?? undefined,
      });
    }
    case 'deleteTask': {
      const { id } = event.arguments as { id: string };
      return tasks.deleteTask(id, owner);
    }
    default:
      throw new Error(`Unsupported field: ${event.info.fieldName}`);
  }
};
