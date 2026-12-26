const earthRadiusKm = 6371.0088;
const assumedTravelSpeedKph = 20;
const supportedCities = new Set([
  "Bengaluru",
  "Mumbai",
  "Delhi",
  "Hyderabad",
  "Chennai",
  "Pune",
]);
const supportedVegTypes = new Set(["veg", "egg", "nonveg"]);

export class CatalogServiceError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function invalidQuery(message) {
  return new CatalogServiceError(400, "invalid_query", message);
}

function parseIntegerParameter(params, name, { defaultValue, min, max }) {
  const value = params.get(name);
  if (value === null) {
    return defaultValue;
  }
  if (!/^\d+$/.test(value)) {
    throw invalidQuery(`${name} must be a whole number.`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw invalidQuery(`${name} must be between ${min} and ${max}.`);
  }
  return parsed;
}

function parseMaxPrice(params, profile) {
  const value = params.get("max_price");
  if (value === null) {
    return Math.round(profile.default_budget * 100);
  }
  if (!/^\d+(?:\.\d{1,2})?$/.test(value)) {
    throw invalidQuery("max_price must be a non-negative rupee amount with up to two decimals.");
  }
  const rupees = Number(value);
  const paise = Math.round(rupees * 100);
  if (!Number.isSafeInteger(paise) || paise > 10_000_000) {
    throw invalidQuery("max_price must not exceed 100000 rupees.");
  }
  return paise;
}

function parseRating(params) {
  const value = params.get("min_rating");
  if (value === null) {
    return 0;
  }
  if (!/^\d(?:\.\d)?$/.test(value)) {
    throw invalidQuery("min_rating must be a number between 0 and 5.");
  }
  const rating = Number(value);
  if (rating < 0 || rating > 5) {
    throw invalidQuery("min_rating must be a number between 0 and 5.");
  }
  return rating;
}

function parseCatalogFilters(url, profile) {
  const params = url.searchParams;
  const requestedCity = params.get("city");
  const city = requestedCity !== null
    ? [...supportedCities].find(
        (supportedCity) => supportedCity.toLowerCase() === requestedCity.trim().toLowerCase(),
      )
    : profile.city;
  if (!city) {
    throw invalidQuery("city must be one of the supported Twiggy cities.");
  }
  if (city !== profile.city) {
    throw invalidQuery("city must match the authenticated user's profile.");
  }

  const cuisineValue = params.get("cuisine");
  const cuisine = cuisineValue === null ? null : cuisineValue.trim();
  if (cuisineValue !== null && (cuisine.length === 0 || cuisine.length > 80)) {
    throw invalidQuery("cuisine must contain between 1 and 80 characters.");
  }

  const vegType = params.get("veg");
  if (vegType !== null && !supportedVegTypes.has(vegType)) {
    throw invalidQuery("veg must be veg, egg or nonveg.");
  }

  let openNow = null;
  if (params.has("open_now")) {
    const value = params.get("open_now");
    if (value !== "true" && value !== "false") {
      throw invalidQuery("open_now must be true or false.");
    }
    openNow = value === "true";
  }

  const maxEtaMinutes = params.has("max_eta_minutes")
    ? parseIntegerParameter(params, "max_eta_minutes", {
        defaultValue: null,
        min: 1,
        max: 1440,
      })
    : null;
  const coordinates = profile.address
    && Number.isFinite(profile.address.lat)
    && Number.isFinite(profile.address.lng);
  if (maxEtaMinutes !== null && !coordinates) {
    throw invalidQuery("Set delivery address coordinates before filtering by ETA.");
  }

  return {
    city,
    cuisine,
    vegType,
    maxPricePaise: parseMaxPrice(params, profile),
    minRating: parseRating(params),
    maxEtaMinutes,
    openNow,
    page: parseIntegerParameter(params, "page", {
      defaultValue: 1,
      min: 1,
      max: 1_000_000,
    }),
    pageSize: parseIntegerParameter(params, "limit", {
      defaultValue: 20,
      min: 1,
      max: 100,
    }),
  };
}

function profileDietPredicate(diet, alias) {
  switch (diet) {
    case "veg":
      return `${alias}.veg_type = 'veg'`;
    case "jain":
      return `${alias}.veg_type = 'veg' AND ${alias}.jain_friendly`;
    case "eggetarian":
      return `${alias}.veg_type IN ('veg', 'egg')`;
    case "nonveg":
      return "TRUE";
    default:
      throw new Error("Stored profile has an unsupported diet.");
  }
}

function appendDishFilters(where, values, profile, filters, alias = "d") {
  where.push(profileDietPredicate(profile.diet, alias));
  where.push(`${alias}.price_paise <= $${values.push(filters.maxPricePaise)}`);
  if (filters.vegType !== null) {
    where.push(`${alias}.veg_type = $${values.push(filters.vegType)}`);
  }
  if (profile.allergens.length > 0) {
    where.push(`cardinality(${alias}.allergens) > 0`);
    where.push(`NOT (${alias}.allergens && $${values.push(profile.allergens)}::text[])`);
  }
}

function localMinuteOfDay(date) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const hour = Number(parts.find((part) => part.type === "hour")?.value);
  const minute = Number(parts.find((part) => part.type === "minute")?.value);
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) {
    throw new Error("Could not determine local time in Asia/Kolkata.");
  }
  return hour * 60 + minute;
}

function parseOpeningHours(openHours) {
  const match = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/.exec(openHours);
  if (!match) {
    throw new Error("Stored restaurant opening hours have an invalid format.");
  }
  const [, rawOpenHour, rawOpenMinute, rawCloseHour, rawCloseMinute] = match;
  const openHour = Number(rawOpenHour);
  const openMinute = Number(rawOpenMinute);
  const closeHour = Number(rawCloseHour);
  const closeMinute = Number(rawCloseMinute);
  if (
    openHour > 23
    || closeHour > 23
    || openMinute > 59
    || closeMinute > 59
  ) {
    throw new Error("Stored restaurant opening hours are invalid.");
  }
  return {
    opensAt: openHour * 60 + openMinute,
    closesAt: closeHour * 60 + closeMinute,
  };
}

export function isRestaurantOpenNow(restaurant, now = new Date()) {
  if (!restaurant.is_open) {
    return false;
  }
  const { opensAt, closesAt } = parseOpeningHours(restaurant.open_hours);
  if (opensAt === closesAt) {
    return true;
  }
  const currentMinute = localMinuteOfDay(now);
  return opensAt < closesAt
    ? currentMinute >= opensAt && currentMinute < closesAt
    : currentMinute >= opensAt || currentMinute < closesAt;
}

function distanceKm(from, to) {
  const radians = (degrees) => degrees * Math.PI / 180;
  const latitudeDelta = radians(to.lat - from.lat);
  const longitudeDelta = radians(to.lng - from.lng);
  const fromLatitude = radians(from.lat);
  const toLatitude = radians(to.lat);
  const haversine = Math.sin(latitudeDelta / 2) ** 2
    + Math.cos(fromLatitude) * Math.cos(toLatitude)
    * Math.sin(longitudeDelta / 2) ** 2;
  const boundedHaversine = Math.min(1, haversine);
  return earthRadiusKm
    * 2
    * Math.atan2(Math.sqrt(boundedHaversine), Math.sqrt(1 - boundedHaversine));
}

function deliveryEstimate(restaurant, profile, prepMinutes) {
  const address = profile.address;
  if (
    !address
    || !Number.isFinite(address.lat)
    || !Number.isFinite(address.lng)
  ) {
    return {
      distance_km: null,
      travel_minutes: null,
      eta_minutes: null,
    };
  }

  const distance = distanceKm(
    { lat: restaurant.latitude, lng: restaurant.longitude },
    { lat: address.lat, lng: address.lng },
  );
  const travelMinutes = Math.ceil(distance / assumedTravelSpeedKph * 60);
  return {
    distance_km: Math.round(distance * 100) / 100,
    travel_minutes: travelMinutes,
    eta_minutes: prepMinutes + travelMinutes,
  };
}

function pageResult(items, filters) {
  const start = (filters.page - 1) * filters.pageSize;
  return {
    items: items.slice(start, start + filters.pageSize),
    page: filters.page,
    page_size: filters.pageSize,
    total: items.length,
    total_pages: Math.ceil(items.length / filters.pageSize),
  };
}

function restaurantResponse(row, profile, now) {
  return {
    id: row.id,
    name: row.name,
    city: row.city,
    cuisine: row.cuisine,
    rating: Number(row.rating),
    open_hours: row.open_hours,
    is_open_now: isRestaurantOpenNow(row, now),
    starting_price_paise: Number(row.starting_price_paise),
    ...deliveryEstimate(row, profile, Number(row.min_prep_minutes)),
  };
}

export function createCatalogService({ pool, now = () => new Date() }) {
  if (!pool || typeof pool.query !== "function") {
    throw new Error("A catalog database pool is required.");
  }

  return {
    async searchRestaurants(profile, filters) {
      const validated = parseCatalogFilters(filters, profile);
      const values = [validated.city];
      const where = ["r.city = $1"];
      if (validated.cuisine !== null) {
        where.push(`lower(r.cuisine) = lower($${values.push(validated.cuisine)})`);
      }
      where.push(`r.rating >= $${values.push(validated.minRating)}`);
      appendDishFilters(where, values, profile, validated);

      const result = await pool.query(
        `SELECT r.id, r.name, r.city, r.cuisine, r.rating, r.open_hours, r.is_open,
                r.latitude, r.longitude,
                min(d.price_paise)::bigint AS starting_price_paise,
                min(d.prep_minutes)::integer AS min_prep_minutes
         FROM twiggie_commerce.restaurants AS r
         JOIN twiggie_commerce.dishes AS d ON d.restaurant_id = r.id
         WHERE ${where.join(" AND ")}
         GROUP BY r.id`,
        values,
      );

      const timestamp = now();
      const items = result.rows
        .map((row) => restaurantResponse(row, profile, timestamp))
        .filter((item) => validated.openNow === null || item.is_open_now === validated.openNow)
        .filter((item) => (
          validated.maxEtaMinutes === null
          || item.eta_minutes <= validated.maxEtaMinutes
        ))
        .sort((left, right) => (
          (left.eta_minutes ?? Number.POSITIVE_INFINITY)
            - (right.eta_minutes ?? Number.POSITIVE_INFINITY)
          || right.rating - left.rating
          || left.id.localeCompare(right.id)
        ));
      return pageResult(items, validated);
    },

    async getRestaurantMenu(profile, restaurantId, filters) {
      if (filters.searchParams.has("cuisine") || filters.searchParams.has("open_now")) {
        throw invalidQuery("cuisine and open_now filters are only supported for restaurant search.");
      }
      const validated = parseCatalogFilters(filters, profile);
      const restaurantResult = await pool.query(
        `SELECT id, name, city, cuisine, rating, open_hours, is_open, latitude, longitude
         FROM twiggie_commerce.restaurants
         WHERE id = $1 AND city = $2`,
        [restaurantId, validated.city],
      );
      const restaurant = restaurantResult.rows[0];
      if (!restaurant) {
        throw new CatalogServiceError(404, "restaurant_not_found", "Restaurant was not found.");
      }
      const timestamp = now();
      const values = [restaurantId];
      const where = ["d.restaurant_id = $1"];
      appendDishFilters(where, values, profile, validated);
      if (validated.minRating > 0) {
        where.push(`d.rating >= $${values.push(validated.minRating)}`);
      }

      const dishesResult = await pool.query(
        `SELECT d.id, d.name, d.veg_type, d.jain_friendly, d.spice_level,
                d.allergens, d.price_paise, d.prep_minutes, d.rating
         FROM twiggie_commerce.dishes AS d
         WHERE ${where.join(" AND ")}`,
        values,
      );
      const dishes = dishesResult.rows
        .map((row) => {
          const estimate = deliveryEstimate(restaurant, profile, Number(row.prep_minutes));
          return {
            id: row.id,
            name: row.name,
            veg_type: row.veg_type,
            jain_friendly: row.jain_friendly,
            spice_level: row.spice_level,
            allergens: row.allergens,
            price_paise: Number(row.price_paise),
            price: Number(row.price_paise) / 100,
            prep_minutes: row.prep_minutes,
            rating: Number(row.rating),
            ...estimate,
          };
        })
        .filter((dish) => (
          validated.maxEtaMinutes === null
          || dish.eta_minutes <= validated.maxEtaMinutes
        ))
        .sort((left, right) => (
          right.rating - left.rating
          || left.price_paise - right.price_paise
          || left.id.localeCompare(right.id)
        ));

      return {
        restaurant: {
          id: restaurant.id,
          name: restaurant.name,
          city: restaurant.city,
          cuisine: restaurant.cuisine,
          rating: Number(restaurant.rating),
          open_hours: restaurant.open_hours,
          is_open_now: isRestaurantOpenNow(restaurant, timestamp),
        },
        ...pageResult(dishes, validated),
      };
    },
  };
}
