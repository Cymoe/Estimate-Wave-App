import { outreachAPI, type OutreachDefinition, type OutreachListSummary } from '../../lib/api';

export type Listed = Pick<OutreachListSummary, 'id' | 'title' | 'rowCount' | 'definition'>;

/** A filter as text that reads the same whatever order its fields or choices were picked in. */
const asked = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map((v) => JSON.stringify(asked(v))).sort()
    : value && typeof value === 'object'
      ? Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, asked(v)])
      : value;

/** The company's list made from the same filter, whatever it's called; nothing when the lists can't be read, so saving goes on. */
export const findSameList = async (organizationId: string, definition: OutreachDefinition): Promise<Listed | undefined> => {
  const wanted = JSON.stringify(asked(definition));
  const lists = await outreachAPI.lists(organizationId).catch(() => []);
  // Cash sales files the agents it finds under the same filter as every Realtor in the county; that one is another list.
  return lists?.find((l) => l.definition && !l.title.startsWith('Agents with cash buyers') && JSON.stringify(asked(l.definition)) === wanted);
};
