declare module "hast" {
  export interface Point { line: number; column: number; offset?: number }
  export interface Position { start: Point; end: Point }
  export interface Data { [key: string]: unknown }
  export interface Text { type: "text"; value: string; data?: Data; position?: Position }
  export interface Comment { type: "comment"; value: string; data?: Data; position?: Position }
  export interface Doctype { type: "doctype"; data?: Data; position?: Position }
  export interface Raw { type: "raw"; value: string; data?: Data; position?: Position }
  export interface Element { type: "element"; tagName: string; properties: Record<string, unknown>; children: ElementContent[]; data?: Data; position?: Position }
  export type ElementContent = Element | Text | Comment | Doctype | Raw;
  export interface Root { type: "root"; children: RootContent[]; data?: Data; position?: Position }
  export type RootContent = ElementContent;
}
