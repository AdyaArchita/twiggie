import {
  EXPECTED_CATALOG_COUNTS,
  rupeesToPaise,
  validateCatalogData,
} from "./catalog-data.js";

const schemaName = "twiggie_commerce";
const batchSize = 250;

function buildRows(rows, columns, mapRow, startIndex) {
  const values = [];
  const placeholders = rows.map((row, rowIndex) => {
    const mapped = mapRow(row);
    const rowPlaceholders = mapped.map((value) => {
      values.push(value);
      return `$${startIndex + values.length}`;
    });
    return `(${rowPlaceholders.join(", ")})`;
  });

  return {
    sql: `(${columns.join(", ")}) VALUES ${placeholders.join(", ")}`,
    values,
  };
}

async function upsertRows(client, { table, columns, rows, mapRow }) {
  const updateClause = columns
    .slice(1)
    .map((column) => `${column} = EXCLUDED.${column}`)
    .concat("updated_at = now()")
    .join(", ");

  for (let offset = 0; offset < rows.length; offset += batchSize) {
    const batch = rows.slice(offset, offset + batchSize);
    const built = buildRows(batch, columns, mapRow, 0);
    await client.query(
      `INSERT INTO ${schemaName}.${table} ${built.sql}
       ON CONFLICT (id) DO UPDATE SET ${updateClause}`,
      built.values,
    );
  }
}

export async function seedCatalog(pool, catalog) {
  validateCatalogData(catalog);
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    try {
      await upsertRows(client, {
        table: "restaurants",
        columns: [
          "id",
          "name",
          "city",
          "cuisine",
          "description",
          "latitude",
          "longitude",
          "rating",
          "open_hours",
          "is_open",
          "price_band",
        ],
        rows: catalog.restaurants,
        mapRow: (restaurant) => [
          restaurant.id,
          restaurant.name,
          restaurant.city,
          restaurant.cuisine,
          restaurant.description,
          restaurant.lat,
          restaurant.lng,
          restaurant.rating,
          restaurant.open_hours,
          restaurant.is_open,
          restaurant.price_band,
        ],
      });
      await upsertRows(client, {
        table: "dishes",
        columns: [
          "id",
          "restaurant_id",
          "name",
          "veg_type",
          "jain_friendly",
          "spice_level",
          "allergens",
          "price_paise",
          "prep_minutes",
          "rating",
        ],
        rows: catalog.dishes,
        mapRow: (dish) => [
          dish.id,
          dish.restaurant_id,
          dish.name,
          dish.veg_type,
          dish.jain_friendly,
          dish.spice_level,
          dish.allergens,
          rupeesToPaise(dish.price),
          dish.prep_minutes,
          dish.rating,
        ],
      });

      const counts = await client.query(`
        SELECT
          (SELECT count(*) FROM ${schemaName}.restaurants)::integer AS restaurants,
          (SELECT count(*) FROM ${schemaName}.dishes)::integer AS dishes
      `);
      const actual = counts.rows[0];
      if (
        actual.restaurants !== EXPECTED_CATALOG_COUNTS.restaurantCount
        || actual.dishes !== EXPECTED_CATALOG_COUNTS.dishCount
      ) {
        throw new Error("Seed verification did not match the expected catalog counts.");
      }

      await client.query("COMMIT");
      return actual;
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          "Catalog seed failed and its transaction could not be rolled back.",
        );
      }
      throw error;
    }
  } finally {
    client.release();
  }
}
