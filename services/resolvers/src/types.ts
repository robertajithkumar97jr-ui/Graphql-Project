export type TaskStatus = 'TODO' | 'IN_PROGRESS' | 'DONE';

export interface Task {
  id: string;
  title: string;
  description: string | null;
  status: TaskStatus;
  owner: string;
  createdAt: string;
  updatedAt: string;
}

/** Shape of the event AppSync sends to a Lambda direct resolver. */
export interface AppSyncEvent<TArgs = Record<string, unknown>> {
  arguments: TArgs;
  identity?: { sub?: string; username?: string; claims?: Record<string, unknown> } | null;
  info: { fieldName: string; parentTypeName: string };
}
