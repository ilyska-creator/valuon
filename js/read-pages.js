// Build a fresh PostgREST query per page. Use the actual number returned
// because the API can impose a smaller cap than the requested range.
export async function readPages(build, key = 'id') {
    const rows = [];
    const seen = new Set();
    let expected;
    while (true) {
        const offset = rows.length;
        const result = await build(offset ? {} : { count: 'exact' })
            .order(key, { ascending: true })
            .range(offset, offset + 499);
        if (result.error) return result;
        if (!offset) expected = result.count;
        const page = result.data;
        if (!Array.isArray(page) || (!page.length && expected != null && offset < expected)) {
            return { data: null, error: new Error('Incomplete page') };
        }
        for (const row of page) {
            if (row[key] == null || seen.has(row[key])) {
                return { data: null, error: new Error('Missing or repeated page key') };
            }
            seen.add(row[key]);
            rows.push(row);
        }
        if (expected != null && rows.length > expected) {
            return { data: null, error: new Error('Row count changed during paging') };
        }
        if (!page.length || rows.length === expected) return { data: rows, error: null };
    }
}
