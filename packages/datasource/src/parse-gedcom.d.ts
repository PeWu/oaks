declare module 'parse-gedcom' {
  export interface ParsedGedcomEntry {
    level: number;
    pointer: string;
    tag: string;
    data: string;
    tree: ParsedGedcomEntry[];
  }
  export function parse(input: string): ParsedGedcomEntry[];
}
