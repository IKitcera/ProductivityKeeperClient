import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';

/** a category, subcategory or task in the picker; only categories and tasks can be picked */
export interface PickerNode {
  kind: 'category' | 'subcategory' | 'task';
  id: number;
  text: string;
  color?: string;
  children?: PickerNode[];
}

export interface PickedLabel {
  label: string;
  /** set when a category or task was picked from the tree; absent for typed text */
  kind?: 'category' | 'subcategory' | 'task';
  id?: number;
  color?: string;
}

interface Row {
  key: string;
  node: PickerNode;
  depth: number;
  hasChildren: boolean;
  expanded: boolean;
  /** the text split around the search match */
  parts: [string, string, string];
}

let nextId = 0;

/**
 * A block label: free text, or a category / task picked from a searchable tree
 * that opens under the field.
 */
@Component({
  selector: 'app-focus-label-picker',
  standalone: true,
  templateUrl: './focus-label-picker.component.html',
  styleUrls: ['./focus-label-picker.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FocusLabelPickerComponent {
  readonly value = input('');
  readonly tree = input<PickerNode[]>([]);
  readonly placeholder = input('');
  /** adder mode: a pick is emitted and the field empties; typed text is never kept */
  readonly adder = input(false);
  readonly picked = output<PickedLabel>();

  readonly panelId = `fc-lp-${nextId++}`;
  readonly text = signal('');
  /** the typed filter; empty = the whole tree */
  readonly query = signal('');
  readonly isOpen = signal(false);
  readonly active = signal(-1);
  private readonly expanded = signal(new Set<string>());
  private readonly panelEl = viewChild<ElementRef<HTMLElement>>('panel');

  readonly rows = computed<Row[]>(() => {
    const q = this.query().trim().toLowerCase();
    const open = this.expanded();
    const rows: Row[] = [];
    const walk = (nodes: PickerNode[], depth: number, parentKey: string) => {
      for (const node of nodes) {
        const key = `${parentKey}/${node.kind}:${node.id}`;
        const children = node.children ?? [];
        if (q && !matches(node, q)) continue;
        // while searching, every branch with a match is open
        const expanded = q ? children.some(c => matches(c, q)) : open.has(key);
        rows.push({key, node, depth, hasChildren: children.length > 0, expanded, parts: split(node.text, q)});
        if (expanded) walk(children, depth + 1, key);
      }
    };
    walk(this.tree(), 0, '');
    return rows;
  });

  constructor() {
    effect(() => {
      const v = this.value();
      if (!this.isOpen()) this.text.set(v);
    });
    // keep the highlighted row in view
    effect(() => {
      const i = this.active();
      const panel = this.panelEl()?.nativeElement;
      panel?.querySelectorAll<HTMLElement>('[role="treeitem"]')[i]?.scrollIntoView({block: 'nearest'});
    });
  }

  open() {
    if (this.isOpen()) return;
    this.query.set('');
    this.active.set(-1);
    this.isOpen.set(true);
  }

  onInput(text: string) {
    this.text.set(text);
    this.query.set(text);
    this.active.set(text.trim() ? this.firstPickable() : -1);
    this.isOpen.set(true);
  }

  onKey(e: KeyboardEvent) {
    const rows = this.rows();
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        this.open();
        this.active.set(Math.min(rows.length - 1, this.active() + 1));
        break;
      case 'ArrowUp':
        e.preventDefault();
        this.active.set(Math.max(-1, this.active() - 1));
        break;
      case 'ArrowRight': {
        const row = rows[this.active()];
        if (row?.hasChildren && !row.expanded && !this.query()) {
          e.preventDefault();
          this.toggle(row);
        }
        break;
      }
      case 'ArrowLeft': {
        const row = rows[this.active()];
        if (row?.hasChildren && row.expanded && !this.query()) {
          e.preventDefault();
          this.toggle(row);
        }
        break;
      }
      case 'Enter': {
        e.preventDefault();
        const row = rows[this.active()];
        if (this.isOpen() && row) this.choose(row);
        else if (this.adder()) this.close();
        else this.commitText();
        break;
      }
      case 'Escape':
        if (this.isOpen()) {
          e.preventDefault();
          this.text.set(this.value());
          this.close();
        }
        break;
    }
  }

  onBlur() {
    if (!this.isOpen()) return;
    this.commitText();
  }

  choose(row: Row) {
    const n = row.node;
    this.text.set(this.adder() ? '' : n.text);
    this.picked.emit({label: n.text, kind: n.kind, id: n.id, color: n.color});
    this.close();
  }

  toggle(row: Row, e?: Event) {
    e?.stopPropagation();
    if (this.query()) return;
    const next = new Set(this.expanded());
    if (next.has(row.key)) next.delete(row.key);
    else next.add(row.key);
    this.expanded.set(next);
  }

  kindText(kind: PickerNode['kind']) {
    return kind === 'task' ? 'задача' : kind === 'category' ? 'категорія' : 'підкатегорія';
  }

  private commitText() {
    if (this.adder()) {
      this.text.set('');
      this.close();
      return;
    }
    const text = this.text().trim();
    if (text !== this.value().trim()) this.picked.emit({label: text});
    this.close();
  }

  private close() {
    this.isOpen.set(false);
    this.query.set('');
    this.active.set(-1);
  }

  /** while searching: the first row that matches itself (not just through a child) */
  private firstPickable(): number {
    return this.rows().findIndex(r => r.parts[1] !== '');
  }
}

function matches(node: PickerNode, q: string): boolean {
  return node.text.toLowerCase().includes(q) || (node.children ?? []).some(c => matches(c, q));
}

function split(text: string, q: string): [string, string, string] {
  const at = q ? text.toLowerCase().indexOf(q) : -1;
  if (at < 0) return [text, '', ''];
  return [text.slice(0, at), text.slice(at, at + q.length), text.slice(at + q.length)];
}
