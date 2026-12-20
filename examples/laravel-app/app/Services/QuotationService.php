<?php
namespace App\Services;

use App\Models\Inquiry;
use App\Models\Quotation;

class QuotationService
{
    public function quoteFor(Inquiry $inquiry): Quotation
    {
        $premium = $this->calculatePremium($inquiry->product, $inquiry->age ?? 30);
        return Quotation::create(['inquiry_id' => $inquiry->id, 'premium' => $premium]);
    }

    private function calculatePremium(string $product, int $age): int
    {
        $base = match ($product) { 'life' => 500, 'health' => 300, 'motor' => 200, default => 100 };
        if ($age > 60) { $base *= 2; } elseif ($age > 45) { $base = (int) ($base * 1.5); } elseif ($age < 25) { $base += 50; }
        return $base;
    }
}
