<?php
// GET /api/maps-link?url=<maps.app.goo.gl link> -> { "url": the full Google Maps URL }, which carries the coordinates.
// A browser can't read a cross-site redirect, so the server follows it. Same contract as expandMapsLink()
// in src/server/adminApi.ts — change both together. Only the rebuilt Google short-link URL is ever requested.

header('Content-Type: application/json');

function out($code, $body) { http_response_code($code); echo json_encode($body); exit; }

/** Same rule as shortMapsLink() in src/features/properties/geo.ts. */
function short_link($text) {
    return preg_match('~(?:https?://)?(maps\.app\.goo\.gl/[\w-]+|goo\.gl/maps/[\w-]+)~i', (string) $text, $m) ? 'https://' . $m[1] : null;
}

if ($_SERVER['REQUEST_METHOD'] !== 'GET') out(405, ['error' => 'GET only']);
$next = short_link($_GET['url'] ?? '');
if (!$next) out(400, ['error' => 'Not a Google Maps short link.']);

// A short link can hop to another short link; stop at the first real Maps URL.
for ($hop = 0; $hop < 3 && short_link($next) === $next; $hop++) {
    $ch = curl_init($next);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_FOLLOWLOCATION => false,
        CURLOPT_TIMEOUT => 8,
        CURLOPT_PROTOCOLS => CURLPROTO_HTTPS,
    ]);
    curl_exec($ch);
    $loc = curl_getinfo($ch, CURLINFO_REDIRECT_URL);
    $err = curl_error($ch);
    curl_close($ch);
    if ($err) out(502, ['error' => "Could not open the short link ($err). Paste the full address-bar URL instead."]);
    if (!$loc) out(404, ['error' => 'That short link did not lead anywhere. Check it opens in Google Maps.']);
    $next = $loc;
}

out(200, ['url' => $next]);
