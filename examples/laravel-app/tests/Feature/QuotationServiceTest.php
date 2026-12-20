<?php
namespace Tests\Feature;

use App\Services\QuotationService;
use PHPUnit\Framework\TestCase;

class QuotationServiceTest extends TestCase
{
    public function test_quote(): void { $this->assertTrue(class_exists(QuotationService::class)); }
}
