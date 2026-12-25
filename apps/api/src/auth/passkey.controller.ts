import { Body, Controller, Delete, Get, HttpCode, Param, Post, Req } from "@nestjs/common";
import {
  PasskeyRegistrationVerifyRequestSchema,
  PasskeyStepUpVerifyRequestSchema,
  type PasskeyDeleteResponse,
  type PasskeyItem,
  type PasskeyListResponse,
  type PasskeyStepUpVerifyResponse,
} from "@aidevteam/contracts";
import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/server";
import { randomUUID } from "node:crypto";
import type { Request } from "express";
import { getAuth } from "../rbac/auth-context";
import { Authenticated } from "../rbac/decorators";
import { parseOr422 } from "../validation";
import { PasskeyService } from "./passkey.service";

/**
 * WebAuthn passkey registration, management and 5-minute session-bound step-up (SEC-2, ADR-015 §2.3).
 * All routes require an authenticated session; mutating routes are CSRF-protected by RbacGuard (Origin === PUBLIC_BASE_URL).
 */
@Controller("auth")
export class PasskeyController {
  constructor(private readonly passkeys: PasskeyService) {}

  @Authenticated()
  @Get("passkeys")
  async list(@Req() req: Request): Promise<PasskeyListResponse> {
    const items = await this.passkeys.listPasskeys(getAuth(req).userId);
    return { items };
  }

  @Authenticated()
  @Post("passkeys/registration/options")
  @HttpCode(200)
  async registrationOptions(@Req() req: Request): Promise<PublicKeyCredentialCreationOptionsJSON> {
    return this.passkeys.startRegistration(getAuth(req));
  }

  @Authenticated()
  @Post("passkeys/registration/verify")
  @HttpCode(201)
  async registrationVerify(@Req() req: Request, @Body() body: unknown): Promise<PasskeyItem> {
    const input = parseOr422(PasskeyRegistrationVerifyRequestSchema, body);
    return this.passkeys.verifyRegistration(getAuth(req), input, randomUUID());
  }

  @Authenticated()
  @Delete("passkeys/:id")
  @HttpCode(200)
  async remove(@Req() req: Request, @Param("id") id: string): Promise<PasskeyDeleteResponse> {
    return this.passkeys.revokeOwnPasskey(getAuth(req), id, randomUUID());
  }

  @Authenticated()
  @Post("step-up/options")
  @HttpCode(200)
  async stepUpOptions(@Req() req: Request): Promise<PublicKeyCredentialRequestOptionsJSON> {
    return this.passkeys.startStepUp(getAuth(req));
  }

  @Authenticated()
  @Post("step-up/verify")
  @HttpCode(200)
  async stepUpVerify(@Req() req: Request, @Body() body: unknown): Promise<PasskeyStepUpVerifyResponse> {
    const input = parseOr422(PasskeyStepUpVerifyRequestSchema, body);
    return this.passkeys.verifyStepUp(getAuth(req), input, randomUUID());
  }
}
