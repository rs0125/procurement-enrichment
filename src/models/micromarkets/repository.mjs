import geometry from '../../lib/micromarkets/geometry.cjs';

const validPoint = (lat, lng) => Number.isFinite(lat) && Number.isFinite(lng)
  && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;

async function marketsForTagging(tx) {
  const markets = await tx.$queryRawUnsafe('SELECT id,name,geometry FROM micro_market ORDER BY id');
  // Refuse an incomplete calculation instead of clearing tags from a bad shape.
  for (const market of markets) {
    const shape = market.geometry?.type === 'Feature' ? market.geometry.geometry : market.geometry;
    const polygons = shape?.type === 'Polygon' ? [shape.coordinates]
      : shape?.type === 'MultiPolygon' ? shape.coordinates : null;
    if (!Array.isArray(polygons) || !polygons.length || polygons.some(polygon =>
      !Array.isArray(polygon) || !polygon.length || polygon.some(ring =>
        !Array.isArray(ring) || ring.length < 4 || ring.some(point =>
          !Array.isArray(point) || !validPoint(point[1], point[0]))))) {
      throw Object.assign(new Error('Invalid micromarket geometry'), {code:'invalid_micromarket_geometry'});
    }
  }
  return markets;
}

// Caller already owns the warehouse/coordinate locks. Tags and the successful
// geocode must commit together, including when invoked through a queue receipt.
export async function tagGeocodedWarehouse(tx, warehouseId, latitude, longitude) {
  const tags = geometry.resolveTags(await marketsForTagging(tx), latitude, longitude);
  await tx.$executeRawUnsafe(`UPDATE "Warehouse" SET micromarket=$2::text[]
    WHERE id=$1 AND micromarket IS DISTINCT FROM $2::text[]`, warehouseId, tags);
}

export class MicroMarketRepository {
  constructor(prisma) { this.prisma = prisma; }

  async page({after=0, limit=200, dryRun=false, signal}={}) {
    if (!Number.isSafeInteger(after) || after < 0 || !Number.isInteger(limit) || limit < 1 || limit > 500) {
      throw new Error('Invalid micromarket page');
    }
    signal?.throwIfAborted();
    return this.prisma.$transaction(async tx => {
      await tx.$executeRawUnsafe("SET LOCAL statement_timeout='5s'");
      await tx.$executeRawUnsafe("SET LOCAL lock_timeout='1s'");
      const markets = await marketsForTagging(tx);
      // Match the worker's lock order: Warehouse, then WarehouseData. Concurrent
      // edits either finish before this read or wait until the new tags commit.
      const rows = await tx.$queryRawUnsafe(`SELECT id,micromarket FROM "Warehouse"
        WHERE id>$1 ORDER BY id LIMIT $2 ${dryRun ? '' : 'FOR UPDATE SKIP LOCKED'}`, after, limit);
      if (!rows.length) return {scanned:0,updated:0,changes:[],nextAfter:null};
      const points = await tx.$queryRawUnsafe(`SELECT "warehouseId",latitude,longitude FROM "WarehouseData"
        WHERE "warehouseId"=ANY($1::int[]) ORDER BY "warehouseId" ${dryRun ? '' : 'FOR UPDATE'}`, rows.map(row=>row.id));
      const byId = new Map(points.map(point=>[point.warehouseId,point]));
      const changes = [];
      for (const row of rows) {
        const point = byId.get(row.id);
        if (!validPoint(point?.latitude, point?.longitude)) continue;
        const tags = geometry.resolveTags(markets, point.latitude, point.longitude);
        if (JSON.stringify(row.micromarket ?? []) !== JSON.stringify(tags)) {
          changes.push({id:row.id,before:row.micromarket ?? [],after:tags});
        }
      }
      signal?.throwIfAborted();
      const updated = dryRun || !changes.length ? 0 : await tx.$executeRawUnsafe(`UPDATE "Warehouse" w
        SET micromarket=p.after FROM jsonb_to_recordset($1::jsonb) AS p(id int,after text[])
        WHERE w.id=p.id`, JSON.stringify(changes));
      signal?.throwIfAborted();
      return {scanned:rows.length,updated,changes,nextAfter:rows.length===limit ? rows.at(-1).id : null};
    }, {maxWait:3000,timeout:8000});
  }
}
