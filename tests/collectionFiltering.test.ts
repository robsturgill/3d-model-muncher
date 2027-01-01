import { describe, it, expect } from 'vitest';
import { applyFiltersToModels, FilterState } from '../src/utils/filterUtils';

const filters: FilterState = {
  search: '', category: 'all', printStatus: 'all', license: 'all', fileType: 'all',
  tags: [], showHidden: false, showMissingImages: false,
};
const models = [{ id: 'plain' }, { id: 'hidden', hidden: true }, { id: 'member', inCollection: true }] as any[];
const ids = (list: any[]) => list.map(m => m.id);

describe('filtering hidden models and collection members in the browser', () => {
  it('leaves both out of the main grid', () => {
    expect(ids(applyFiltersToModels(models, filters))).toEqual(['plain']);
  });

  it('keeps members inside a collection, where only hand-hidden ones are left out', () => {
    expect(ids(applyFiltersToModels(models, filters, { keepCollectionMembers: true }))).toEqual(['plain', 'member']);
  });

  it('shows everything with Show Hidden', () => {
    expect(applyFiltersToModels(models, { ...filters, showHidden: true })).toHaveLength(3);
  });
});
