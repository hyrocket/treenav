import { Platform, Scope, TFolder } from "obsidian";
import { TreeItem } from "../components/TreeItem";
import { TreeRenderer } from "../components/TreeRenderer";
import { OutlineEdge } from "../services/OutlineService";

/**
 * What the tree can do in response to a key. Implemented by TreeNavView.
 *
 * The names are deliberately verbose: TreeNavView extends Obsidian's `View`,
 * whose runtime class carries undocumented members (`open`, `close`, `load`, …)
 * that are absent from obsidian.d.ts. Shadowing one of those compiles cleanly
 * and then breaks the view at runtime, so nothing here uses a bare verb.
 */
export interface TreeKeymapActions {
	hasFocus(): boolean;
	/** True while a row's name is being edited in place. */
	isRenaming(): boolean;
	openItem(item: TreeItem): void;
	renameItem(item: TreeItem): void;
	deleteItem(item: TreeItem): void;
	createNoteIn(folder: TFolder): void;
	createFolderIn(folder: TFolder): void;
	getTargetFolder(): TFolder;
	moveStep(item: TreeItem, delta: -1 | 1): void;
	moveToEdge(item: TreeItem, edge: OutlineEdge): void;
	indentItem(item: TreeItem): void;
	outdentItem(item: TreeItem): void;
}

/**
 * Keyboard navigation, kept apart from the view so the key table stays readable
 * and can grow without dragging the rest of the view along with it.
 *
 * The modifier is Cmd on macOS and Ctrl elsewhere.
 *
 * Obsidian matches its hotkeys on the window, before a key event gets anywhere
 * near the tree, so a listener here never sees a key Obsidian has a use for.
 * Those keys are claimed through a `Scope` instead (see `claimHotkeys`), and
 * everything else arrives as an ordinary event in `handle`.
 *
 * Shift+arrow moves the item rather than extending the selection: this tree is
 * an outline you can rearrange, and that is the more useful thing to reach for.
 * Ranges are picked up with Shift+click instead.
 */
export class TreeKeymap {
	constructor(
		private readonly renderer: TreeRenderer,
		private readonly actions: TreeKeymapActions,
	) {}

	/**
	 * Takes back the keys Obsidian binds by default: F2 edits the open note's
	 * title and Mod+N creates a note wherever new notes go, neither of which is
	 * about the selected row.
	 *
	 * Only those. A key claimed here also beats whatever the user assigned to it
	 * in the hotkey settings, so the rest are left to `handle`.
	 */
	claimHotkeys(scope: Scope): void {
		const claim = (modifiers: ("Mod" | "Shift")[], key: string, run: () => void) => {
			scope.register(modifiers, key, () => {
				// Focus can leave without the scope being popped, if the focused
				// element is removed; then the key is Obsidian's after all.
				if (!this.actions.hasFocus()) return;
				// Swallowed while renaming, or Obsidian would take the key and
				// pull focus out of the field.
				if (!this.actions.isRenaming()) run();
				return false;
			});
		};

		claim([], "F2", () => {
			const selected = this.renderer.getSelected();
			if (selected) this.actions.renameItem(selected);
		});
		claim(["Mod"], "n", () => this.actions.createNoteIn(this.actions.getTargetFolder()));
		claim(["Mod", "Shift"], "n", () =>
			this.actions.createFolderIn(this.actions.getTargetFolder()),
		);
	}

	handle(event: KeyboardEvent): void {
		// While an inline rename is open the input owns every key.
		if (this.actions.isRenaming()) return;

		const mod = Platform.isMacOS ? event.metaKey : event.ctrlKey;

		if (mod && event.key.toLowerCase() === "a") {
			this.renderer.selectAll();
			return consume(event);
		}

		const selected = this.renderer.getSelected();

		// Shift moves the item itself; the bare arrows move the selection.
		if (event.shiftKey && selected && this.moveSelected(selected, event.key)) {
			return consume(event);
		}

		switch (event.key) {
			case "ArrowDown":
				this.step(1);
				return consume(event);

			case "ArrowUp":
				this.step(-1);
				return consume(event);

			case "ArrowRight":
				if (selected) this.expandOrDescend(selected);
				return consume(event);

			case "ArrowLeft":
				if (selected) this.collapseOrAscend(selected);
				return consume(event);

			case "Home":
				this.moveTo(this.renderer.getVisibleItems()[0]);
				return consume(event);

			case "End": {
				const items = this.renderer.getVisibleItems();
				this.moveTo(items[items.length - 1]);
				return consume(event);
			}

			case "Enter":
				if (selected) this.actions.openItem(selected);
				return consume(event);

			case "Backspace":
				// Only macOS, where this is the main delete key; elsewhere
				// Backspace is too easy to hit by accident.
				if (!Platform.isMacOS) return;
				if (selected) this.actions.deleteItem(selected);
				return consume(event);

			case "Delete":
				if (selected) this.actions.deleteItem(selected);
				return consume(event);

			case "Escape":
				// Only when it has something to undo, so Escape still reaches
				// Obsidian when the tree has nothing to narrow.
				if (this.renderer.collapseSelection()) return consume(event);
				return;

			default:
				return;
		}
	}

	/** Handles the Shift+arrow family; returns `false` for keys it does not own. */
	private moveSelected(item: TreeItem, key: string): boolean {
		switch (key) {
			case "ArrowUp":
				this.actions.moveStep(item, -1);
				return true;
			case "ArrowDown":
				this.actions.moveStep(item, 1);
				return true;
			case "ArrowLeft":
				this.actions.outdentItem(item);
				return true;
			case "ArrowRight":
				this.actions.indentItem(item);
				return true;
			case "Home":
				this.actions.moveToEdge(item, "top");
				return true;
			case "End":
				this.actions.moveToEdge(item, "bottom");
				return true;
			default:
				return false;
		}
	}

	/** Moves the selection by `delta` rows, starting at the top when nothing is selected. */
	private step(delta: number): void {
		const items = this.renderer.getVisibleItems();
		if (items.length === 0) return;

		const selected = this.renderer.getSelected();
		if (!selected) {
			this.moveTo(delta > 0 ? items[0] : items[items.length - 1]);
			return;
		}

		const index = items.indexOf(selected);
		if (index === -1) {
			this.moveTo(items[0]);
			return;
		}

		this.moveTo(items[Math.min(Math.max(index + delta, 0), items.length - 1)]);
	}

	private expandOrDescend(item: TreeItem): void {
		if (!item.isFolder) return;
		if (!item.isExpanded) {
			item.setExpanded(true);
			return;
		}
		this.moveTo(item.children[0]);
	}

	private collapseOrAscend(item: TreeItem): void {
		if (item.isFolder && item.isExpanded) {
			item.setExpanded(false);
			return;
		}
		this.moveTo(this.renderer.getParentItem(item));
	}

	private moveTo(item: TreeItem | undefined): void {
		if (!item) return;
		this.renderer.select(item);
		item.scrollIntoView();
	}
}

function consume(event: KeyboardEvent): void {
	event.preventDefault();
	event.stopPropagation();
}
