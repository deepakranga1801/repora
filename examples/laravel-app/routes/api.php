<?php

use App\Http\Controllers\Api\QuotationApiController;
use Illuminate\Support\Facades\Route;

Route::middleware('auth:sanctum')->prefix('v1')->group(function () {
    Route::apiResource('quotations', QuotationApiController::class)->only(['index', 'show']);
    Route::post('webhooks/payment', [QuotationApiController::class, 'paymentWebhook']);
});
