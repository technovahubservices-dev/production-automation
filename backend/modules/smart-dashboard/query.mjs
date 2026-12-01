export function buildQuery(workbook, sheet, query = {}) {
  const match = { workbook: workbook._id, sheet: sheet.id };
  const column = (key) => {
    const c = sheet.columns.find((c) => c.key === key);
    if (!c) throw Object.assign(Error("Unknown column."), { status: 400 });
    return c;
  };
  const clauses = [];
  if (query.search) {
    const search = String(query.search);
    if (search.length > 160)
      throw Object.assign(Error("Search is too long."), { status: 400 });
    const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    clauses.push({
      $or: sheet.columns.map((c) => ({
        $expr: {
          $regexMatch: {
            input: {
              $convert: {
                input: `$values.${c.key}`,
                to: "string",
                onError: "",
                onNull: "",
              },
            },
            regex: escaped,
            options: "i",
          },
        },
      })),
    });
  }
  let filters = query.filterColumn ? [query] : [];
  if (query.filters !== undefined) {
    try {
      if (typeof query.filters !== "string" || query.filters.length > 3000)
        throw Error();
      const additional = JSON.parse(query.filters);
      if (
        !Array.isArray(additional) ||
        filters.length + additional.length > 5 ||
        additional.some(
          (filter) =>
            typeof filter?.filterColumn !== "string" ||
            typeof filter.op !== "string" ||
            typeof filter.value !== "string" ||
            filter.value.length > 160,
        )
      )
        throw Error();
      filters = filters.concat(additional);
    } catch {
      throw Object.assign(
        Error("Invalid filters. Use up to five worksheet filters."),
        {
          status: 400,
        },
      );
    }
  }
  for (const filter of filters) {
    const c = column(filter.filterColumn);
    const key = `values.${c.key}`;
    const op = filter.op || "eq";
    const value = String(filter.value ?? "");
    if (op === "missing") clauses.push({ [key]: null });
    else if (c.type === "number") {
      const number = Number(value);
      if (!value.trim() || !Number.isFinite(number))
        throw Object.assign(Error("Filter requires a finite number."), {
          status: 400,
        });
      const operations = { eq: "$eq", gte: "$gte", lte: "$lte" };
      if (!Object.hasOwn(operations, op))
        throw Object.assign(Error("Invalid numeric operation."), {
          status: 400,
        });
      clauses.push({ [key]: { [operations[op]]: number } });
    } else if (c.type === "date") {
      const date = new Date(value);
      if (!Number.isFinite(+date))
        throw Object.assign(Error("Invalid date filter."), { status: 400 });
      const operations = { eq: "$eq", gte: "$gte", lte: "$lte" };
      if (!Object.hasOwn(operations, op))
        throw Object.assign(Error("Invalid date operation."), { status: 400 });
      clauses.push({ [key]: { [operations[op]]: date.toISOString() } });
    } else if (op === "eq") {
      if (c.type === "boolean" && !["true", "false"].includes(value))
        throw Object.assign(Error("Boolean filter requires true or false."), {
          status: 400,
        });
      clauses.push({ [key]: c.type === "boolean" ? value === "true" : value });
    } else
      throw Object.assign(
        Error("This column supports exact or missing filters."),
        { status: 400 },
      );
  }
  if (clauses.length) match.$and = clauses;
  let sort = { rowNumber: 1 };
  if (query.sort) {
    column(query.sort);
    sort = {
      [`values.${query.sort}`]: query.direction === "desc" ? -1 : 1,
      rowNumber: 1,
    };
  }
  return { match, sort };
}
