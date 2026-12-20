<?php
namespace App\Http\Controllers;

use App\Models\Proposal;
use App\Services\PaymentGateway;
use App\Services\PolicyIssuer;

class PaymentController extends Controller
{
    public function __construct(private PaymentGateway $gateway, private PolicyIssuer $issuer) {}

    public function store(Proposal $proposal)
    {
        $charge = $this->gateway->charge($proposal->premium, $proposal->id);
        if (!$charge) {
            return back()->withErrors(['payment' => 'declined']);
        }
        $policy = $this->issuer->issue($proposal);
        return redirect()->route('policies.show', $policy);
    }
}
