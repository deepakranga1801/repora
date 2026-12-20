<?php
namespace App\Services;

use App\Jobs\SendPolicyDocuments;
use App\Models\Policy;
use App\Models\Proposal;

class PolicyIssuer
{
    public function issue(Proposal $proposal): Policy
    {
        $policy = Policy::create(['proposal_id' => $proposal->id, 'number' => uniqid('POL-')]);
        SendPolicyDocuments::dispatch($policy);
        return $policy;
    }
}
