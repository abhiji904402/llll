import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Request, Response, NextFunction } from 'express';
import {
  getEmployeeByUid,
  verifyEmployeeSessionToken,
} from './employeeService.ts';
import type { AgentTeam, UserRole } from '../src/types.ts';

interface FirebaseConfigFile {
  projectId: string;
}

interface CertCache {
  certs: Record<string, string>;
  expiresAt: number;
}

export interface VerifiedUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  name?: string;
  phone?: string;
  role: UserRole;
  team: AgentTeam;
  authMethod: 'google' | 'employee_password';
  isAdmin: boolean;
}

declare global {
  namespace Express {
    interface Request {
      user?: VerifiedUser;
    }
  }
}

let certCache: CertCache | null = null;

function loadProjectId(): string {
  try {
    const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    const raw = fs.readFileSync(configPath, 'utf-8');
    const parsed = JSON.parse(raw) as FirebaseConfigFile;
    return parsed.projectId || '';
  } catch {
    return '';
  }
}

function getBootstrappedAdminEmail(): string {
  return (process.env.ADMIN_EMAIL || 'abhishek69924@gmail.com').trim().toLowerCase();
}

async function fetchGooglePublicCerts(): Promise<Record<string, string>> {
  if (certCache && Date.now() < certCache.expiresAt) {
    return certCache.certs;
  }

  const resp = await fetch(
    'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com'
  );
  if (!resp.ok) {
    throw new Error('Unable to load Firebase token signing certificates');
  }
  const certs = (await resp.json()) as Record<string, string>;
  const cacheControl = resp.headers.get('cache-control') || '';
  const match = cacheControl.match(/max-age=(\d+)/);
  const ttlSec = match ? Number(match[1]) : 3600;
  certCache = {
    certs,
    expiresAt: Date.now() + ttlSec * 1000,
  };
  return certs;
}

function decodeBase64Url(segment: string): string {
  const padded = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLen), 'base64').toString('utf-8');
}

export async function verifyFirebaseIdToken(token: string): Promise<VerifiedUser> {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed bearer token');
  }

  const [headerB64, payloadB64, signatureB64] = parts;
  const header = JSON.parse(decodeBase64Url(headerB64)) as { alg?: string; kid?: string };
  const payload = JSON.parse(decodeBase64Url(payloadB64)) as {
    aud?: string;
    iss?: string;
    sub?: string;
    exp?: number;
    iat?: number;
    email?: string;
    email_verified?: boolean;
    name?: string;
  };

  const projectId = loadProjectId();
  if (!projectId) {
    throw new Error('Firebase project configuration missing on server');
  }

  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Unsupported token algorithm');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload.exp || payload.exp <= nowSec) {
    throw new Error('Session token has expired');
  }
  if (payload.aud !== projectId) {
    throw new Error('Invalid token audience');
  }
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) {
    throw new Error('Invalid token issuer');
  }
  if (!payload.sub || typeof payload.sub !== 'string') {
    throw new Error('Invalid token subject');
  }

  const certs = await fetchGooglePublicCerts();
  const cert = certs[header.kid];
  if (!cert) {
    throw new Error('Unknown signing key');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();

  const sigBuf = Buffer.from(
    signatureB64.replace(/-/g, '+').replace(/_/g, '/'),
    'base64'
  );
  const isValid = verifier.verify(cert, sigBuf);
  if (!isValid) {
    throw new Error('Invalid token signature');
  }

  const email = (payload.email || '').trim().toLowerCase();
  const emailVerified = Boolean(payload.email_verified);
  const allowedAdminEmail = getBootstrappedAdminEmail();

  if (!emailVerified || !email || email !== allowedAdminEmail) {
    throw new Error(
      `Access denied: Only ${allowedAdminEmail} is authorized to sign in with Google.`
    );
  }

  return {
    uid: payload.sub,
    email: payload.email || allowedAdminEmail,
    emailVerified: true,
    name: payload.name || payload.email?.split('@')[0] || 'Workspace Admin',
    role: 'super_admin',
    team: 'Sales',
    authMethod: 'google',
    isAdmin: true,
  };
}

export async function verifyWorkspaceAuthToken(
  token: string,
  hint?: 'firebase' | 'employee'
): Promise<VerifiedUser> {
  const cleanToken = String(token || '').trim();
  if (!cleanToken) {
    throw new Error('Authentication required');
  }

  if (hint === 'employee' || cleanToken.startsWith('vox_emp.')) {
    const payload = verifyEmployeeSessionToken(cleanToken);
    if (!payload) {
      throw new Error('Employee session expired or invalid. Please sign in again.');
    }
    const emp = await getEmployeeByUid(payload.uid);
    if (!emp || !emp.active) {
      throw new Error('Your employee account has been disabled or removed by Admin.');
    }
    const isAdmin = emp.role === 'super_admin';
    return {
      uid: emp.uid,
      email: `${emp.normalizedPhone}@employee.voxcloud.local`,
      emailVerified: true,
      name: emp.displayName,
      phone: emp.phone,
      role: emp.role,
      team: emp.team,
      authMethod: 'employee_password',
      isAdmin,
    };
  }

  const user = await verifyFirebaseIdToken(cleanToken);
  if (!user.emailVerified) {
    throw new Error('Verified email required');
  }
  return user;
}

export async function requireFirebaseAuth(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const fbHeader = req.headers['x-firebase-auth'];
  const fbToken = Array.isArray(fbHeader) ? fbHeader[0] : fbHeader;

  const empHeader = req.headers['x-employee-auth'];
  const empToken = Array.isArray(empHeader) ? empHeader[0] : empHeader;

  const authHeader = req.headers.authorization || '';
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

  try {
    if (typeof fbToken === 'string' && fbToken.trim().length > 0) {
      req.user = await verifyWorkspaceAuthToken(fbToken.trim(), 'firebase');
      next();
      return;
    }
    if (typeof empToken === 'string' && empToken.trim().length > 0) {
      req.user = await verifyWorkspaceAuthToken(empToken.trim(), 'employee');
      next();
      return;
    }
    if (bearerToken) {
      req.user = await verifyWorkspaceAuthToken(bearerToken);
      next();
      return;
    }
    res.status(401).json({ error: 'Authentication required' });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Invalid token';
    const statusCode = msg.startsWith('Access denied') ? 403 : 401;
    res.status(statusCode).json({ error: msg });
  }
}
