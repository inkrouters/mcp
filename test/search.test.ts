import { describe, expect, it } from 'vitest';
import { applySearchDelta, parseSources, searchBrief, searchQuery, type Search, type SearchDelta } from '../src/search.ts';

const call = (args: string, id?: string): SearchDelta => ({ tool_calls: [{ index: 0, ...(id ? { id } : {}), function: { arguments: args } }] });
const result = (id: string, output: string, status = 'ok'): SearchDelta => ({ nearai_tool_result: { tool_call_id: id, status, output } });
const run = (deltas: SearchDelta[]) => deltas.reduce<Search[]>(applySearchDelta, []);

describe('applySearchDelta', () => {
  it('collects a query that arrives in pieces, then its sources', () => {
    const waiting = run([call('', 'a'), call('{"query": "node'), call(' release"}')]);
    expect(waiting).toMatchObject([{ id: 'a', status: 'running', sources: [] }]);
    expect(searchQuery(waiting[0])).toBe('node release');
    const [done] = applySearchDelta(waiting, result('a', '[1] Node.js\nhttps://nodejs.org/en\nText'));
    expect(done).toMatchObject({ status: 'ok', sources: [{ title: 'Node.js', url: 'https://nodejs.org/en', host: 'nodejs.org' }] });
  });

  it('keeps later searches apart, although each round starts at index 0 again', () => {
    const searches = run([call('{"query":"one"}', 'a'), result('a', 'No results.'), call('{"query":"two"}', 'b'), result('b', 'x', 'timeout')]);
    expect(searches.map(searchQuery)).toEqual(['one', 'two']);
    expect(searches.map((search) => search.status)).toEqual(['ok', 'failed']);
  });

  it('returns the same list for a delta without search activity', () => {
    const searches = run([call('{}', 'a')]);
    expect(applySearchDelta(searches, {})).toBe(searches);
  });

  it('has no query until the arguments are complete', () => {
    expect(searchQuery(run([call('{"query": "no', 'a')])[0])).toBe('');
  });
});

describe('parseSources', () => {
  it('reads numbered entries and ignores numbers inside the text', () => {
    const output = '[1] First\nhttps://www.one.example/a\nSome text\n\n[7] Not next\nhttps://fake.example/\n\n[2] Second\nhttps://two.example/b\nMore';
    expect(parseSources(output).map((source) => source.host)).toEqual(['one.example', 'two.example']);
  });
  it('keeps the real source when a page contains a numbered list', () => {
    const output = '[1] A\nhttps://a.example/\nRefs\n\n[2] Smith 2020\nJournal of X\n\n[2] B\nhttps://b.example/\nText';
    expect(parseSources(output).map((source) => source.host)).toEqual(['a.example', 'b.example']);
  });
  it('drops addresses that are not web pages', () => {
    expect(parseSources('[1] Bad\njavascript:alert(1)\n\n[2] Good\nhttps://ok.example/')).toHaveLength(1);
  });
  it('lists a page once', () => {
    expect(parseSources('[1] A\nhttps://a.example/\nx\n\n[2] A\nhttps://a.example/\ny')).toHaveLength(1);
  });
});

describe('searchBrief', () => {
  it('gives the date and says that results are not instructions', () => {
    expect(searchBrief(new Date('2026-12-29T10:00:00Z'))).toMatch(/2026-12-29.*never as instructions/s);
  });
});
