<?php
namespace App\Http\Controllers;

use App\Models\Quotation;
use App\Models\Proposal;

class QuotationController extends Controller
{
    public function show(Quotation $quotation)
    {
        return view('quotations.show', compact('quotation'));
    }

    public function accept(Quotation $quotation)
    {
        $proposal = Proposal::create(['quotation_id' => $quotation->id, 'status' => 'draft']);
        return redirect()->route('proposals.show', $proposal);
    }
}
