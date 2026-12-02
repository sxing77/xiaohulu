/**
 * Persistent Desktop Sticky Notes store (`~/.xiaohulu/notes.json`).
 *
 * Each sticky note is an independent resizable, draggable desktop card
 * that replaces paid sticky-note apps and mirrors updates into LBM.
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { lbmIngestNote } from './lbm.js';

export interface StickyNote {
  id: string;
  title: string;
  content: string;
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
  alwaysOnTop: boolean;
  color: 'cream' | 'white' | 'sage';
  createdAt: number;
  updatedAt: number;
}

export class NotesStore {
  private notes: StickyNote[] = [];
  private file: string;

  constructor(homeDir: string) {
    this.file = path.join(homeDir, 'notes.json');
  }

  async load(): Promise<StickyNote[]> {
    try {
      const raw = await fs.readFile(this.file, 'utf8');
      const parsed = JSON.parse(raw) as { notes?: StickyNote[] };
      if (Array.isArray(parsed?.notes)) {
        this.notes = parsed.notes;
      }
    } catch {
      // Seed one welcoming sticky note on first launch so the user sees it immediately
      const now = Date.now();
      this.notes = [
        {
          id: 'note_welcome',
          title: '随手便签',
          content: '- [ ] Alt+Q 唤起顶部灵动岛提问\n- [ ] 右下角可自由拖拽调整便签大小\n- [ ] 写下的内容自动同步进 LBM 记忆库',
          x: 64,
          y: 120,
          width: 270,
          height: 220,
          visible: true,
          alwaysOnTop: false,
          color: 'cream',
          createdAt: now,
          updatedAt: now,
        },
      ];
      await this.save();
    }
    return this.list();
  }

  list(): StickyNote[] {
    return [...this.notes].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  get(id: string): StickyNote | undefined {
    return this.notes.find((n) => n.id === id);
  }

  async create(partial: Partial<StickyNote> = {}): Promise<StickyNote> {
    const now = Date.now();
    const offset = (this.notes.length % 5) * 28;
    const note: StickyNote = {
      id: `note_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      title: partial.title?.trim() || '新便签',
      content: partial.content ?? '',
      x: partial.x ?? 80 + offset,
      y: partial.y ?? 120 + offset,
      width: partial.width ?? 270,
      height: partial.height ?? 220,
      visible: partial.visible ?? true,
      alwaysOnTop: partial.alwaysOnTop ?? false,
      color: partial.color ?? 'cream',
      createdAt: now,
      updatedAt: now,
    };
    this.notes.push(note);
    await this.save();

    if (note.content.trim()) {
      void lbmIngestNote(`[桌面便签: ${note.title}]\n${note.content}`, 'notes');
    }
    return note;
  }

  async update(id: string, patch: Partial<StickyNote>, syncLbm = false): Promise<StickyNote | null> {
    const note = this.notes.find((n) => n.id === id);
    if (!note) return null;

    if (patch.title !== undefined) note.title = patch.title;
    if (patch.content !== undefined) note.content = patch.content;
    if (typeof patch.x === 'number') note.x = Math.round(patch.x);
    if (typeof patch.y === 'number') note.y = Math.round(patch.y);
    if (typeof patch.width === 'number') note.width = Math.max(180, Math.round(patch.width));
    if (typeof patch.height === 'number') note.height = Math.max(120, Math.round(patch.height));
    if (typeof patch.visible === 'boolean') note.visible = patch.visible;
    if (typeof patch.alwaysOnTop === 'boolean') note.alwaysOnTop = patch.alwaysOnTop;
    if (patch.color) note.color = patch.color;
    note.updatedAt = Date.now();

    await this.save();

    if (syncLbm && note.content.trim()) {
      void lbmIngestNote(`[桌面便签: ${note.title}]\n${note.content}`, 'notes');
    }
    return note;
  }

  async remove(id: string): Promise<boolean> {
    const before = this.notes.length;
    this.notes = this.notes.filter((n) => n.id !== id);
    if (this.notes.length !== before) {
      await this.save();
      return true;
    }
    return false;
  }

  private async save(): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await fs.writeFile(this.file, JSON.stringify({ version: 1, notes: this.notes }, null, 2), 'utf8');
  }
}
