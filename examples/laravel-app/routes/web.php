<?php

use App\Http\Controllers\InquiryController;
use App\Http\Controllers\QuotationController;
use App\Http\Controllers\ProposalController;
use App\Http\Controllers\PaymentController;
use App\Http\Controllers\PolicyController;
use Illuminate\Support\Facades\Route;

Route::view('/', 'home')->name('home');
Route::get('/inquiry', [InquiryController::class, 'create'])->name('inquiry.create');
Route::post('/inquiry', [InquiryController::class, 'store'])->name('inquiry.store');

Route::middleware('auth')->group(function () {
    Route::get('/quotations/{quotation}', [QuotationController::class, 'show'])->name('quotations.show');
    Route::post('/quotations/{quotation}/accept', [QuotationController::class, 'accept'])->name('quotations.accept');
    Route::get('/proposals/{proposal}', [ProposalController::class, 'show'])->name('proposals.show');
    Route::post('/proposals/{proposal}/pay', [PaymentController::class, 'store'])->name('payments.store');
    Route::get('/policies/{policy}', [PolicyController::class, 'show'])->name('policies.show');
});
