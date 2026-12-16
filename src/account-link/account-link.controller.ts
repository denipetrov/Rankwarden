import { Body, Controller, HttpCode, HttpStatus, Post, UsePipes } from '@nestjs/common';

import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { AccountLinkRegistry, type AccountLinkResult } from './account-link.registry.js';
import {
  accountCharactersSchema,
  type AccountCharactersInput,
} from './dto/account-characters.dto.js';

@Controller('accounts')
export class AccountLinkController {
  constructor(private readonly registry: AccountLinkRegistry) {}

  /**
   * Replaces a player account's characters: Soulseeker sends every character
   * of the Battle.net account after a login. Idempotent.
   *
   * Never a 404: a character not stored yet is recorded all the same, and
   * carries the account when a ladder or board first lists it. An empty list
   * unlinks every character of the account.
   */
  @Post('characters')
  @HttpCode(HttpStatus.OK)
  @UsePipes(new ZodValidationPipe(accountCharactersSchema))
  async setCharacters(@Body() body: AccountCharactersInput): Promise<AccountLinkResult> {
    return this.registry.link(body.accountId, body.characters);
  }
}
