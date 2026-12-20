<?php
namespace App\Http\Controllers;

use App\Models\Proposal;

class ProposalController extends Controller
{
    public function show(Proposal $proposal)
    {
        return view('proposals.show', ['proposal' => $proposal]);
    }
}
