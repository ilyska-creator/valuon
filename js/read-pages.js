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

// Keep the committed prefix intact when a later request fails or becomes stale.
export async function readCursorPrefix(fetchPage, target, page = null, records = []) {
    if (page && (!page.next || records.length >= target)) return { page, records };
    const seen = new Set(records.map(row => row.id));
    const cursors = new Set();
    const result = records.slice();
    while (!page || (page.next && result.length < target)) {
        const cursor = page?.next;
        if (cursor) {
            if (cursors.has(cursor.id)) throw new Error('Repeated receipt cursor');
            cursors.add(cursor.id);
        }
        page = await fetchPage(cursor);
        if (page.next && cursors.has(page.next.id)) throw new Error('Repeated receipt cursor');
        for (const row of page.records) {
            if (row.id == null) throw new Error('Missing receipt id');
            if (!seen.has(row.id)) result.push(row);
            seen.add(row.id);
        }
    }
    return { page, records: result };
}
