import { Body, Controller, Delete, HttpCode, HttpStatus, Param, Post, Put } from '@nestjs/common';

import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import {
  createLfgListingSchema,
  replaceLfgListingSchema,
  type CreateLfgListingInput,
  type ReplaceLfgListingInput,
} from './dto/lfg-listing.dto.js';
import type { StoredLfgListing } from './lfg-listing.entity.js';
import { LfgListingsService } from './lfg-listings.service.js';

/** A body that fails the schema means Soulseeker and Rankwarden have drifted: logged at error. */
const PIPE_OPTIONS = { message: 'Invalid listing', logAs: LfgListingsService.name };

/**
 * Soulseeker's Looking for group listings. Internal, like the sync endpoints:
 * no authentication, the NetworkPolicy admits only Soulseeker's namespace.
 * One attempt each; Soulseeker does not retry.
 */
@Controller('lfg/listings')
export class LfgListingsController {
  constructor(private readonly listings: LfgListingsService) {}

  /** Stores a new listing at version 1. 400 on an invalid body or a past end, 409 if the id is taken. */
  @Post()
  @HttpCode(HttpStatus.OK)
  async create(
    @Body(new ZodValidationPipe(createLfgListingSchema, PIPE_OPTIONS)) body: CreateLfgListingInput,
  ): Promise<{ listing: StoredLfgListing }> {
    return { listing: await this.listings.create(body.listing) };
  }

  /**
   * Replaces the listing if it is still at `body.version`. 400 on an invalid
   * body, an id that differs from the path, a fixed field changed or a past
   * end; 404 with no live listing; 412 with the stored version when it moved on.
   */
  @Put(':id')
  async replace(
    @Param('id') id: string,
    @Body(new ZodValidationPipe(replaceLfgListingSchema, PIPE_OPTIONS))
    body: ReplaceLfgListingInput,
  ): Promise<{ listing: StoredLfgListing }> {
    return { listing: await this.listings.replace(id, body.version, body.listing) };
  }

  /** Removes a live listing: the poster's own, or a moderator's removal. 404 with none. */
  @Delete(':id')
  delete(@Param('id') id: string): Promise<{ deleted: true }> {
    return this.listings.delete(id);
  }
}
