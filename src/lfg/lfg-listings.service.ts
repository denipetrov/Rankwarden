import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  PreconditionFailedException,
} from '@nestjs/common';
import { MongoServerError } from 'mongodb';

import { LFG_LISTINGS_COLLECTION } from '../database/collections.js';
import { MongoService } from '../database/mongo.service.js';
import type { LfgListingInput } from './dto/lfg-listing.dto.js';
import type { LfgListingDocument, StoredLfgListing } from './lfg-listing.entity.js';

/** MongoDB's duplicate key error. */
const DUPLICATE_KEY = 11000;

/**
 * Stores Soulseeker's Looking for group listings, and guards them with a
 * version: no LFG rule is applied here (Soulseeker keeps them all).
 *
 * Every lookup and write filters on `expiresAt > now`: the TTL index removes
 * an ended listing only when its monitor next runs, about once a minute, and
 * until then the listing must already count as gone.
 */
@Injectable()
export class LfgListingsService {
  private readonly logger = new Logger(LfgListingsService.name);

  constructor(private readonly mongo: MongoService) {}

  private get listings() {
    return this.mongo.collection<LfgListingDocument>(LFG_LISTINGS_COLLECTION);
  }

  /** Inserts a new listing at version 1. 409 if the id is taken. */
  async create(listing: LfgListingInput): Promise<StoredLfgListing> {
    const now = new Date();
    this.refuseEnded(listing, now);

    const document = toDocument(listing, 1);
    try {
      await this.listings.insertOne(document);
    } catch (error) {
      if (error instanceof MongoServerError && error.code === DUPLICATE_KEY) {
        throw new ConflictException({ message: `Listing ${listing.id} exists` });
      }
      throw error;
    }

    return toStored(document);
  }

  /**
   * Replaces the listing if it is still at `version`, the one Soulseeker read.
   *
   * One atomic `replaceOne` filtered on the version, never a read, a compare
   * and a write: a second replace could land between them. 412 with the stored
   * version when another replace won; 404 when there is no live listing.
   */
  async replace(id: string, version: number, listing: LfgListingInput): Promise<StoredLfgListing> {
    if (listing.id !== id) {
      throw this.drift(`Listing id ${listing.id} does not match the path's ${id}`);
    }

    const now = new Date();
    const stored = await this.listings.findOne({ _id: id, expiresAt: { $gt: now } });
    if (!stored) throw noListing(id);

    const changed = fixedFieldsChanged(stored, listing);
    if (changed.length > 0) {
      throw this.drift(`Listing ${id}: ${changed.join(', ')} cannot change`);
    }
    this.refuseEnded(listing, now);

    const document = toDocument(listing, version + 1);
    const result = await this.listings.replaceOne(
      { _id: id, version, expiresAt: { $gt: now } },
      document,
    );

    if (result.matchedCount === 0) {
      const current = await this.listings.findOne(
        { _id: id, expiresAt: { $gt: now } },
        { projection: { version: 1 } },
      );
      if (!current) throw noListing(id);
      throw new PreconditionFailedException({
        message: 'The listing has changed',
        version: current.version,
      });
    }

    return toStored(document);
  }

  /** Removes a live listing. 404 when there is none. */
  async delete(id: string): Promise<{ deleted: true }> {
    const result = await this.listings.deleteOne({ _id: id, expiresAt: { $gt: new Date() } });
    if (result.deletedCount === 0) throw noListing(id);

    return { deleted: true };
  }

  /**
   * An end already past. Not drift (Soulseeker may have computed it a moment
   * ago), so a warning rather than an error.
   */
  private refuseEnded(listing: LfgListingInput, now: Date): void {
    if (new Date(listing.expiresAt) > now) return;

    this.logger.warn(`Listing ${listing.id} refused: it ends at ${listing.expiresAt}, in the past`);
    throw new BadRequestException({
      message: 'Invalid listing',
      issues: [{ path: 'listing.expiresAt', message: 'is not in the future' }],
    });
  }

  /** A body Soulseeker should never have sent: logged at error, as the schemas have drifted. */
  private drift(message: string): BadRequestException {
    this.logger.error(message);
    return new BadRequestException({ message });
  }
}

function noListing(id: string): NotFoundException {
  return new NotFoundException({ message: `No listing ${id}` });
}

/** The fields a listing keeps for life, which a replace must not change. */
function fixedFieldsChanged(stored: LfgListingDocument, listing: LfgListingInput): string[] {
  const changed: string[] = [];
  if (stored.type !== listing.type) changed.push('type');
  if (stored.region !== listing.region) changed.push('region');
  if (stored.createdAt.getTime() !== new Date(listing.createdAt).getTime()) {
    changed.push('createdAt');
  }
  if (stored.owner.accountId !== listing.owner.accountId) changed.push('owner.accountId');

  return changed;
}

/** The listing as stored: the four fields Rankwarden owns, and the rest as sent. */
function toDocument(listing: LfgListingInput, version: number): LfgListingDocument {
  const { id, createdAt, updatedAt, expiresAt, ...rest } = listing;
  const requesterIds = [
    ...new Set(
      [...listing.pending, ...listing.approved, ...listing.rejected].map((r) => r.accountId),
    ),
  ];

  return {
    ...rest,
    _id: id,
    version,
    createdAt: new Date(createdAt),
    updatedAt: new Date(updatedAt),
    expiresAt: new Date(expiresAt),
    requesterIds,
  } as LfgListingDocument;
}

/** The answer: the listing in the shape it was sent, with `id`, `version` and ISO times. */
function toStored(document: LfgListingDocument): StoredLfgListing {
  // `requesterIds` is Rankwarden's, for its index; Soulseeker ignores it.
  const { _id, createdAt, updatedAt, expiresAt, ...rest } = document;
  delete (rest as Partial<LfgListingDocument>).requesterIds;

  return {
    ...rest,
    id: _id,
    createdAt: createdAt.toISOString(),
    updatedAt: updatedAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
  } as StoredLfgListing;
}
