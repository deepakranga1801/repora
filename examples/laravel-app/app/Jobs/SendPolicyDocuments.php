<?php
namespace App\Jobs;

use App\Models\Policy;
use Illuminate\Contracts\Queue\ShouldQueue;

class SendPolicyDocuments implements ShouldQueue
{
    public function __construct(public Policy $policy) {}

    public function handle(): void
    {
        $this->policy->update(['documents_sent' => true]);
    }
}
