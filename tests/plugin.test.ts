import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from 'obsidian-test-mocks/obsidian';
import OpmlNoteImportPlugin, { ImportModal } from '../src/main';
import { DEFAULT_SETTINGS, normalizeSettings } from '../src/settings';
import { bindPro, resetPro } from '../src/pro';
import { DEFAULT_LAYOUT, cleanLayout, compareText, declaredEncoding, planImport, safeName } from '../src/outline';
import manifest from '../manifest.json';
const XML = '<opml><body><outline text="A"><outline text="one"/></outline><outline text="B" note="Detail"/></body></opml>';
function plugin(files: Record<string, string> = { 'Outline.opml': XML }) { return new OpmlNoteImportPlugin(App.createConfigured__({ files }) as never, manifest as never); }
afterEach(() => resetPro());
describe('vault import', () => {
 it('loads defaults', async () => { const p = plugin(); await p.loadSettings(); expect(p.settings).toEqual(DEFAULT_SETTINGS); });
 it('repairs bad settings', () => { expect(normalizeSettings({ layout: { folder: 5 }, presets: 'bad' })).toEqual(DEFAULT_SETTINGS); expect(normalizeSettings(null)).toEqual(DEFAULT_SETTINGS); });
 it('creates roots in order and keeps existing notes', async () => { const p = plugin(); const first = await p.runImport('Outline.opml', DEFAULT_LAYOUT); expect(first.created).toEqual(['OPML imports/A.md', 'OPML imports/B.md']); expect(first.errors).toEqual([]); const second = await p.runImport('Outline.opml', DEFAULT_LAYOUT); expect(second.created).toEqual([]); expect(second.skipped).toEqual(first.created); const a = p.app.vault.getAbstractFileByPath(first.created[0]!)!; expect(await p.app.vault.read(a as never)).toContain('- one'); });
 it('uses the layout captured before an asynchronous file read', async () => { const p = plugin(); const layout = { ...DEFAULT_LAYOUT }; vi.spyOn(p.app.vault, 'read').mockImplementation(async () => { layout.folder = 'Changed'; return XML; }); const result = await p.preview('Outline.opml', layout); expect(result.notes[0]?.path).toBe('OPML imports/A.md'); });
 it('rejects malformed XML before writing', async () => { const p = plugin({ 'Outline.opml': '<opml><body>' }); const create = vi.spyOn(p.app.vault, 'create'); await expect(p.runImport('Outline.opml', DEFAULT_LAYOUT)).rejects.toThrow('Invalid XML'); expect(create).not.toHaveBeenCalled(); });
 it('rejects a file that blocks the destination', async () => { const p = plugin({ 'Outline.opml': XML, 'Blocked': 'note' }); await expect(p.preview('Outline.opml', { ...DEFAULT_LAYOUT, folder: 'Blocked/Notes' })).rejects.toThrow('blocks'); });
 it('free account cannot save presets or compare repeats', async () => { const p = plugin(); expect(await p.savePreset('Plan', DEFAULT_LAYOUT)).toBe(false); await expect(p.repeatPreview('Outline.opml', DEFAULT_LAYOUT)).rejects.toThrow('Pro'); });
 it('Pro saves a layout and previews changed text without writing', async () => { bindPro({ isPro: () => true, onChange: () => () => {} } as never); const p = plugin(); vi.spyOn(p, 'saveSettings').mockResolvedValue(); expect(await p.savePreset('Plan', DEFAULT_LAYOUT)).toBe(true); expect(p.settings.presets[0]?.name).toBe('Plan'); await p.runImport('Outline.opml', DEFAULT_LAYOUT); const a = p.app.vault.getAbstractFileByPath('OPML imports/A.md'); await p.app.vault.modify(a as never, '# Personal edit\n'); const create = vi.spyOn(p.app.vault, 'create'); const rows = await p.repeatPreview('Outline.opml', DEFAULT_LAYOUT); expect(rows[0]).toContain('changed'); expect(rows[0]).toContain('- # Personal edit'); expect(rows[1]).toContain('unchanged'); expect(create).not.toHaveBeenCalled(); expect(await p.app.vault.read(a as never)).toBe('# Personal edit\n'); });
 it('preserves source provenance in YAML', () => { expect(planImport(XML, 'Folder/Outline.opml').notes[0]?.content).toContain('opml_source_id: Folder/Outline.opml#1'); });
 it('classifies changed and unchanged text', () => { expect(compareText('A\n', 'A\n').status).toBe('unchanged'); expect(compareText('A\n', 'B\n')).toEqual({ status: 'changed', added: ['B'], removed: ['A'] }); });
 it('makes no request for feeds or external declarations', () => { const fetch = vi.spyOn(globalThis, 'fetch'); try { planImport('<opml><body><outline text="Feed" xmlUrl="https://example.invalid/feed"/></body></opml>'); expect(() => planImport('<!DOCTYPE opml SYSTEM "https://example.invalid/entity"><opml><body/></opml>')).toThrow('DOCTYPE'); expect(fetch).not.toHaveBeenCalled(); } finally { fetch.mockRestore(); } });
 it('rejects size and depth limits', () => { expect(() => planImport(' '.repeat(2_000_001))).toThrow('2 MB'); expect(() => planImport('<opml><body>' + '<outline>'.repeat(100) + '</outline>'.repeat(100) + '</body></opml>')).toThrow('100 level'); });
 it('handles UTF-8 BOM in XML input and note titles', () => {
  const plan = planImport(`\uFEFF<?xml version="1.0" encoding="UTF-8"?>${XML}`);
  expect(plan.notes.map((n) => n.path)).toEqual(['OPML imports/A.md', 'OPML imports/B.md']);
  expect(safeName('\uFEFFTitle\x7F')).toBe('Title');
  expect(declaredEncoding('')).toBeNull();
 });
 it('normalizes CRLF line endings in compareText', () => {
  expect(compareText('# A\r\n\r\n- one\r\n', '# A\n\n- one\n')).toEqual({ status: 'unchanged', added: [], removed: [] });
  expect(compareText('# A\r\n- old\r\n', '# A\n- new\n')).toEqual({ status: 'changed', added: ['- new'], removed: ['- old'] });
 });
 it('normalizes Windows backslash paths and blocks Windows traversal', async () => {
  expect(cleanLayout({ ...DEFAULT_LAYOUT, folder: 'Notes\\Sub' }).folder).toBe('Notes/Sub');
  expect(() => cleanLayout({ ...DEFAULT_LAYOUT, folder: '..\\private' })).toThrow('Use a vault folder');
  expect(() => cleanLayout({ ...DEFAULT_LAYOUT, depth: Number.NaN })).toThrow('Use a level');
  const p = plugin({ 'Folder/Outline.opml': XML });
  const plan = await p.preview('Folder\\Outline.opml', DEFAULT_LAYOUT);
  expect(plan.notes[0]?.path).toBe('OPML imports/A.md');
  await expect(p.preview('', DEFAULT_LAYOUT)).rejects.toThrow('Select an OPML file');
 });
 it('guards unload lifecycle and rejects imports after onunload', async () => {
  const p = plugin();
  p.openImport('Outline.opml');
  p.onunload();
  expect(p.pro).toBeNull();
  await expect(p.runImport('Outline.opml', DEFAULT_LAYOUT)).rejects.toThrow('stopped');
 });
 it('falls back to title or Untitled when outline text is empty or whitespace', () => {
  const plan = planImport('<opml><body><outline text="   " title="From Title"/><outline text=""/></body></opml>');
  expect(plan.notes.map((n) => n.path)).toEqual(['OPML imports/From Title.md', 'OPML imports/Untitled.md']);
  expect(plan.notes[0]?.content).toContain('# From Title');
  expect(plan.notes[1]?.content).toContain('# Untitled');
 });
 it('announces preview output and errors with accessible ARIA roles', async () => {
  const p = plugin({});
  const modal = new ImportModal(p);
  modal.open();
  const output = modal.contentEl.querySelector('.opml-note-import-output');
  expect(output?.getAttribute('aria-live')).toBe('polite');
  await modal.showPreview();
  const err = modal.contentEl.querySelector('.opml-note-import-error');
  expect(err?.getAttribute('role')).toBe('alert');
  expect(err?.textContent).toBe('Select an OPML file in the vault.');
  modal.close();
 });
});
