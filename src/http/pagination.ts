export type PageQuery = {
  page: number;
  pageSize: number;
  offset: number;
};

export function readPage(query: Record<string, unknown>): PageQuery {
  const page = Math.max(1, Number(query.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 25));
  return { page, pageSize, offset: (page - 1) * pageSize };
}

export function pagePayload<T>(
  items: T[],
  totalItems: number,
  page: PageQuery,
) {
  return {
    items,
    page: page.page,
    pageSize: page.pageSize,
    totalItems,
    totalPages: totalItems === 0 ? 0 : Math.ceil(totalItems / page.pageSize),
  };
}
