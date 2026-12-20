<?php
namespace App\Services;

use Illuminate\Support\Facades\Http;

class PaymentGateway
{
    public function charge(int $amount, int $reference): bool
    {
        $response = Http::post('https://api.payments.example.com/v1/charges', ['amount' => $amount, 'reference' => $reference]);
        return $response->successful();
    }
}
