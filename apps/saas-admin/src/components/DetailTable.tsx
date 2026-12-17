import { Table, type TableColumn, type TableProps } from "@markiro/ui";

export type DetailColumn<Row> = TableColumn<Row> & Required<Pick<TableColumn<Row>, "render">>;
type Props<Row> = Omit<TableProps<Row>, "columns" | "className"> & { columns: DetailColumn<Row>[] };

// Keep one set of controls and one keyboard order when a table becomes a list.
export function DetailTable<Row>({ columns, ...props }: Props<Row>) {
  return (
    <Table
      {...props}
      className={columns.length > 6 ? "detail-table detail-table--dense" : "detail-table"}
      columns={columns.map((column) => ({
        ...column,
        wrap: true,
        wrapTitle: true,
        render: (row: Row) => (
          <>
            <span className="detail-table__caption" aria-hidden="true">
              {column.title}
            </span>
            <div className="detail-table__value">{column.render(row)}</div>
          </>
        ),
      }))}
    />
  );
}
