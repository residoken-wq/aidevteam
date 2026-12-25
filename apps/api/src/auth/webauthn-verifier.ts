import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type GenerateAuthenticationOptionsOpts,
  type GenerateRegistrationOptionsOpts,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type VerifiedAuthenticationResponse,
  type VerifiedRegistrationResponse,
  type VerifyAuthenticationResponseOpts,
  type VerifyRegistrationResponseOpts,
} from "@simplewebauthn/server";

/**
 * Thin boundary over @simplewebauthn/server (v14.2.1) so tests can inject a boundary stub
 * when synthetic WebAuthn hardware attestation/assertion objects are impractical, while
 * real cryptographic verification can also be exercised against @simplewebauthn/server directly.
 */
export interface WebAuthnVerifier {
  generateRegistrationOptions(opts: GenerateRegistrationOptionsOpts): Promise<PublicKeyCredentialCreationOptionsJSON>;
  verifyRegistrationResponse(opts: VerifyRegistrationResponseOpts): Promise<VerifiedRegistrationResponse>;
  generateAuthenticationOptions(opts: GenerateAuthenticationOptionsOpts): Promise<PublicKeyCredentialRequestOptionsJSON>;
  verifyAuthenticationResponse(opts: VerifyAuthenticationResponseOpts): Promise<VerifiedAuthenticationResponse>;
}

export class SimpleWebAuthnVerifier implements WebAuthnVerifier {
  generateRegistrationOptions(opts: GenerateRegistrationOptionsOpts): Promise<PublicKeyCredentialCreationOptionsJSON> {
    return generateRegistrationOptions(opts);
  }

  verifyRegistrationResponse(opts: VerifyRegistrationResponseOpts): Promise<VerifiedRegistrationResponse> {
    return verifyRegistrationResponse(opts);
  }

  generateAuthenticationOptions(
    opts: GenerateAuthenticationOptionsOpts,
  ): Promise<PublicKeyCredentialRequestOptionsJSON> {
    return generateAuthenticationOptions(opts);
  }

  verifyAuthenticationResponse(opts: VerifyAuthenticationResponseOpts): Promise<VerifiedAuthenticationResponse> {
    return verifyAuthenticationResponse(opts);
  }
}
