
/* =========================================================
   1. IMPORTS
========================================================= */

import { neon } from "@neondatabase/serverless";
import { evaluationProfiles } from "./EvaluationProfiles.js";


/* =========================================================
   2. SESSION TOKEN – CREATION AND VERIFICATION
========================================================= */

// Creates a signed session token for an authenticated user.
async function createSessionToken(userId, secret) {
    const encoder = new TextEncoder();

    const header = {
        alg: "HS256",
        typ: "JWT"
    };

    const payload = {
        sub: userId,
        iat: Math.floor(Date.now() / 1000)
    };

    const base64UrlEncode = (data) => {
        const bytes = encoder.encode(JSON.stringify(data));

        return btoa(String.fromCharCode(...bytes))
            .replace(/\+/g, "-")
            .replace(/\//g, "_")
            .replace(/=+$/, "");
    };

    const encodedHeader = base64UrlEncode(header);
    const encodedPayload = base64UrlEncode(payload);
    const message = `${encodedHeader}.${encodedPayload}`;

    const key = await crypto.subtle.importKey(
        "raw",
        encoder.encode(secret),
        {
            name: "HMAC",
            hash: "SHA-256"
        },
        false,
        ["sign"]
    );

    const signature = await crypto.subtle.sign(
        "HMAC",
        key,
        encoder.encode(message)
    );

    const encodedSignature = btoa(
        String.fromCharCode(...new Uint8Array(signature))
    )
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");

    return `${message}.${encodedSignature}`;
}


// Verifies a session token and returns its payload if valid.
async function verifySessionToken(token, secret) {
    try {
        const parts = token.split(".");

        if (parts.length !== 3)
            return null;

        const [header, payload, signature] = parts;
        const encoder = new TextEncoder();

        const key = await crypto.subtle.importKey(
            "raw",
            encoder.encode(secret),
            {
                name: "HMAC",
                hash: "SHA-256"
            },
            false,
            ["verify"]
        );

        const base64UrlDecode = (value) => {
            const base64 = value
                .replace(/-/g, "+")
                .replace(/_/g, "/");

            const padded = base64.padEnd(
                Math.ceil(base64.length / 4) * 4,
                "="
            );

            return Uint8Array.from(
                atob(padded),
                c => c.charCodeAt(0)
            );
        };

        const message = `${header}.${payload}`;

        const isValid = await crypto.subtle.verify(
            "HMAC",
            key,
            base64UrlDecode(signature),
            encoder.encode(message)
        );

        if (!isValid)
            return null;

        const decodedHeader = JSON.parse(
            new TextDecoder().decode(base64UrlDecode(header))
        );

        const decodedPayload = JSON.parse(
            new TextDecoder().decode(base64UrlDecode(payload))
        );

        if (
            decodedHeader.alg !== "HS256" ||
            decodedHeader.typ !== "JWT" ||
            typeof decodedPayload.sub !== "string" ||
            !decodedPayload.sub ||
            typeof decodedPayload.iat !== "number"
        ) {
            return null;
        }

        return decodedPayload;
    } catch (error) {
        return null;
    }
}


/* =========================================================
   3. EVALUATION PROFILE
========================================================= */

// Returns an active evaluation profile by ID.
function getEvaluationProfile(profileId) {
    const profile = evaluationProfiles[profileId];

    if (!profile || !profile.isActive)
        return null;

    return profile;
}


/* =========================================================
   4. PASSWORD HASHING AND VERIFICATION
========================================================= */

// Derives a password hash using PBKDF2 and the stored salt.
async function hashPassword(password, salt) {
    const encoder = new TextEncoder();

    const passwordKey = await crypto.subtle.importKey(
        "raw",
        encoder.encode(password),
        "PBKDF2",
        false,
        ["deriveBits"]
    );

    const hash = await crypto.subtle.deriveBits(
        {
            name: "PBKDF2",
            salt: salt,
            iterations: 100000,
            hash: "SHA-256"
        },
        passwordKey,
        256
    );

    return new Uint8Array(hash);
}


// Compares two hashes without stopping at the first differing byte.
function compareHashes(hash1, hash2) {
    if (hash1.length !== hash2.length)
        return false;

    let difference = 0;

    for (let i = 0; i < hash1.length; i++)
        difference |= hash1[i] ^ hash2[i];

    return difference === 0;
}


/* =========================================================
   5. CONVAI API – TOKEN RETRIEVAL
========================================================= */

// Requests a Convai token using the API key stored in Cloudflare.
async function getConvaiToken(env, corsHeaders) {
    try {
        const response = await fetch(env.URL, {
            method: "POST",
            headers: {
                "CONVAI-API-KEY": env.CONVAI_API_KEY,
                "Content-Type": "application/json"
            },
            body: "{}"
        });

        const data = await response.json();

        if (!response.ok || !data.apiAuthToken) {
            return Response.json({
                success: false,
                message: "Could not retrieve Convai token"
            }, {
                status: 502,
                headers: corsHeaders
            });
        }

        return Response.json({
            success: true,
            apiAuthToken: data.apiAuthToken,
            expirationTime: data.expirationTime
        }, {
            headers: corsHeaders
        });

    } catch (error) {
        console.error("Convai error:", error);

        return Response.json({
            success: false,
            message: "Internal server error"
        }, {
            status: 500,
            headers: corsHeaders
        });
    }
}


/* =========================================================
   6. CONVAI API – CONVERSATION EVALUATION
========================================================= */

// Validates the request and sends the conversation to Convai for evaluation.
async function evaluateConversation(env, corsHeaders, body) {
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
        return Response.json({
            success: false,
            message: "Invalid request body"
        }, {
            status: 400,
            headers: corsHeaders
        });
    }

    const { session_id, character_id, evaluation_profile_id } = body;

    // Validate required fields.
    if (
        typeof session_id !== "string" ||
        typeof character_id !== "string" ||
        typeof evaluation_profile_id !== "string" ||
        !session_id.trim() ||
        !character_id.trim() ||
        !evaluation_profile_id.trim()
    ) {
        return Response.json({
            success: false,
            message: "Missing or invalid evaluation data"
        }, {
            status: 400,
            headers: corsHeaders
        });
    }

    // Find the requested active evaluation profile.
    const profile = getEvaluationProfile(evaluation_profile_id);

    if (!profile) {
        return Response.json({
            success: false,
            message: "Evaluation profile not found or inactive"
        }, {
            status: 404,
            headers: corsHeaders
        });
    }

    try {
        const response = await fetch(
            "https://api.convai.com/character/evaluate_conversation",
            {
                method: "POST",
                headers: {
                    "CONVAI-API-KEY": env.CONVAI_API_KEY,
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    session_id: session_id.trim(),
                    character_id: character_id.trim(),
                    prompt: profile.prompt,
                    variables: {}
                })
            }
        );

        const data = await response.json();

        if (!response.ok) {
            console.error(
                "Convai evaluation error:",
                response.status,
                data
            );

            return Response.json({
                success: false,
                message: "Convai evaluation failed",
                convaiStatus: response.status,
                convaiError: data
            }, {
                status: 502,
                headers: corsHeaders
            });
        }

        let parsedEvaluation;

        try {
            parsedEvaluation = JSON.parse(data.evaluation);
        } catch {
            console.error("Could not parse Convai evaluation:", data.evaluation);

            return Response.json({
                success: false,
                message: "Invalid evaluation response from Convai"
            }, {
                status: 502,
                headers: corsHeaders
            });
        }

        return Response.json({
            success: true,
            evaluation_profile_id: profile.id,
            evaluation_profile_version: profile.version,
            evaluation: parsedEvaluation
        }, {
            headers: corsHeaders
        });

    } catch (error) {
        console.error("Evaluation error:", error);

        return Response.json({
            success: false,
            message: "Internal server error"
        }, {
            status: 500,
            headers: corsHeaders
        });
    }
}


/* =========================================================
   7. WORKER – REQUEST ROUTING AND CORS
========================================================= */

export default {
    async fetch(request, env) {
        // Configure CORS headers for client requests.
        const corsHeaders = {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "POST, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type",
            "Content-Type": "application/json"
        };

        // Handle CORS preflight requests.
        if (request.method === "OPTIONS") {
            return new Response(null, {
                headers: corsHeaders
            });
        }

        if (request.method !== "POST") {
            return new Response("Method not allowed", {
                status: 405,
                headers: corsHeaders
            });
        }

        const path = new URL(request.url).pathname;


        /* -----------------------------------------------------
           7.1 AATE VR – NO LOGIN REQUIRED
        ----------------------------------------------------- */

        // Retrieve a Convai token without user authentication.
        if (path === "/token")
            return getConvaiToken(env, corsHeaders);

        // Request an evaluation without user authentication.
        if (path === "/evaluate") {
            let body;

            try {
                body = await request.json();
            } catch {
                return Response.json({
                    success: false,
                    message: "Invalid JSON"
                }, {
                    status: 400,
                    headers: corsHeaders
                });
            }

            return evaluateConversation(env, corsHeaders, body);
        }


        /* -----------------------------------------------------
           7.2 MAIN PROJECT – TOKEN REFRESH
        ----------------------------------------------------- */

        // Refresh a Convai token using an existing session token.
        if (path === "/auth/refresh") {
            let body;

            try {
                body = await request.json();
            } catch {
                return Response.json({
                    success: false,
                    message: "Invalid JSON"
                }, {
                    status: 400,
                    headers: corsHeaders
                });
            }

            if (
                body === null ||
                typeof body !== "object" ||
                Array.isArray(body) ||
                typeof body.sessionToken !== "string" ||
                !body.sessionToken
            ) {
                return Response.json({
                    success: false,
                    message: "Session token is required"
                }, {
                    status: 400,
                    headers: corsHeaders
                });
            }

            if (!env.SESSION_SECRET) {
                return Response.json({
                    success: false,
                    message: "Session configuration error"
                }, {
                    status: 500,
                    headers: corsHeaders
                });
            }

            const session = await verifySessionToken(
                body.sessionToken,
                env.SESSION_SECRET
            );

            if (!session) {
                return Response.json({
                    success: false,
                    message: "Invalid session"
                }, {
                    status: 401,
                    headers: corsHeaders
                });
            }

            return getConvaiToken(env, corsHeaders);
        }


        /* -----------------------------------------------------
           7.3 MAIN PROJECT – LOGIN AND AUTHENTICATED ENDPOINTS
        ----------------------------------------------------- */

        // Only these endpoints require user authentication.
        if (path !== "/auth/token" && path !== "/auth/evaluate") {
            return Response.json({
                success: false,
                message: "Endpoint not found"
            }, {
                status: 404,
                headers: corsHeaders
            });
        }

        // Read login data from the request.
        let body;

        try {
            body = await request.json();
        } catch {
            return Response.json({
                success: false,
                message: "Invalid JSON"
            }, {
                status: 400,
                headers: corsHeaders
            });
        }

        // Validate the request body.
        if (
            body === null ||
            typeof body !== "object" ||
            Array.isArray(body)
        ) {
            return Response.json({
                success: false,
                message: "Invalid request body"
            }, {
                status: 400,
                headers: corsHeaders
            });
        }

        // Read and validate login credentials.
        const userId = body.userId;
        const password = body.password;

        if (
            typeof userId !== "string" ||
            typeof password !== "string" ||
            userId.trim().length === 0 ||
            password.length === 0
        ) {
            return Response.json({
                success: false,
                message: "User ID and password are required"
            }, {
                status: 400,
                headers: corsHeaders
            });
        }

        const normalizedUserId = userId.trim();


        /* -----------------------------------------------------
           7.4 DATABASE – RETRIEVE USER CREDENTIALS
        ----------------------------------------------------- */

        let users;

        try {
            const sql = neon(env.DB_COMPLETEURL);

            users = await sql`
                SELECT hashedpw, salt
                FROM users
                WHERE userid = ${normalizedUserId}
                LIMIT 1
            `;

        } catch (error) {
            console.error(
                "Database error:",
                error?.name,
                error?.message
            );

            return Response.json({
                success: false,
                message: "Database connection failed"
            }, {
                status: 500,
                headers: corsHeaders
            });
        }

        if (users.length === 0) {
            return Response.json({
                success: false,
                message: "Invalid credentials"
            }, {
                status: 401,
                headers: corsHeaders
            });
        }


        /* -----------------------------------------------------
           7.5 AUTHENTICATION – VERIFY PASSWORD
        ----------------------------------------------------- */

        let passwordIsValid;

        try {
            const storedHash = new Uint8Array(users[0].hashedpw);
            const salt = new Uint8Array(users[0].salt);
            const calculatedHash = await hashPassword(password, salt);

            passwordIsValid = compareHashes(
                calculatedHash,
                storedHash
            );

        } catch (error) {
            console.error("Password verification error:", error);

            return Response.json({
                success: false,
                message: "Authentication failed"
            }, {
                status: 500,
                headers: corsHeaders
            });
        }

        if (!passwordIsValid) {
            return Response.json({
                success: false,
                message: "Invalid credentials"
            }, {
                status: 401,
                headers: corsHeaders
            });
        }


        /* -----------------------------------------------------
           7.6 AUTHENTICATED EVALUATION
        ----------------------------------------------------- */

        // Return an evaluation after successful authentication.
        if (path === "/auth/evaluate")
            return evaluateConversation(env, corsHeaders, body);


        /* -----------------------------------------------------
           7.7 AUTHENTICATED TOKEN – CREATE SESSION
        ----------------------------------------------------- */

        try {
            if (!env.SESSION_SECRET) {
                return Response.json({
                    success: false,
                    message: "Session configuration error"
                }, {
                    status: 500,
                    headers: corsHeaders
                });
            }

            const sessionToken = await createSessionToken(
                normalizedUserId,
                env.SESSION_SECRET
            );

            return Response.json({
                success: true,
                sessionToken: sessionToken
            }, {
                headers: corsHeaders
            });

        } catch (error) {
            console.error("Session creation error:", error);

            return Response.json({
                success: false,
                message: "Could not create login session"
            }, {
                status: 500,
                headers: corsHeaders
            });
        }
    }
};
