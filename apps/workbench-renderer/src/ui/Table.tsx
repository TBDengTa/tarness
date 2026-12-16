import type { ReactNode } from "react";

export interface TableColumn<T> {
  readonly key: string;
  readonly header: ReactNode;
  readonly render: (row: T, index: number) => ReactNode;
  readonly align?: "start" | "center" | "end";
  readonly width?: string;
}

export interface TableProps<T> {
  readonly columns: readonly TableColumn<T>[];
  readonly rows: readonly T[];
  readonly rowKey: (row: T, index: number) => string | number;
  readonly empty?: ReactNode;
  readonly ariaLabel?: string;
  readonly className?: string;
}

/** Token-styled data table shared by panels; callers keep data and copy. */
export function Table<T>({ columns, rows, rowKey, empty, ariaLabel, className = "" }: TableProps<T>) {
  if (rows.length === 0 && empty !== undefined) return <div className="tarness-table-empty">{empty}</div>;
  return (
    <div className={`tarness-table-wrap ${className}`.trim()}>
      <table className="tarness-table" aria-label={ariaLabel}>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column.key} scope="col" data-align={column.align ?? "start"} style={column.width ? { width: column.width } : undefined}>
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={rowKey(row, index)}>
              {columns.map((column) => (
                <td key={column.key} data-align={column.align ?? "start"}>
                  {column.render(row, index)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
