import type { DataSourceListResponse } from "@agora/contracts";
import { BookOpen, Database, File, Files, FileText, Folder, HardDrive, type LucideIcon, X } from "lucide-react";
import { Button } from "@/components/ui/button";

type SourceKind = DataSourceListResponse["dataSources"][number]["kind"];

const NODE_ICONS: Record<string, LucideIcon> = {
  page: FileText,
  notion_page: FileText,
  database: Database,
  notion_database: Database,
  folder: Folder,
  shared_drive: HardDrive,
  file: File,
};
const SOURCE_ICONS: Record<SourceKind, LucideIcon> = { notion: BookOpen, google_drive: HardDrive, upload: Files };

/** The glyph of a node by its kind, or of a whole Connection by the kind of its data source. */
export function itemIcon(nodeKind: string | null, sourceKind: SourceKind | undefined): LucideIcon {
  if (nodeKind === null) return sourceKind === undefined ? Files : SOURCE_ICONS[sourceKind];
  return NODE_ICONS[nodeKind] ?? FileText;
}

type Props = {
  icon: LucideIcon;
  name: string;
  /** "Notion · Product wiki · Page", or "Everything in this Connection". */
  path: string;
  /** The "x" that takes it out; the page of the Collection turns it off (pen.dev: `-remove`). */
  onRemove?: () => void;
};

/**
 * pen.dev: Collections / Selected item (State=Default), design/241-library-collections. What a Collection picks, in
 * the editor and on its page.
 */
export function SelectedItem({ icon: Icon, name, path, onRemove }: Props) {
  return (
    <li aria-label={name} className="flex h-13 items-center gap-3 rounded-md px-3">
      <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-sm leading-normal font-medium">{name}</span>
        <span className="truncate text-xs leading-normal text-muted-foreground">{path}</span>
      </span>
      {onRemove && (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={`Remove ${name}`}
          onClick={onRemove}
          className="text-foreground hover:text-foreground"
        >
          <X />
        </Button>
      )}
    </li>
  );
}
