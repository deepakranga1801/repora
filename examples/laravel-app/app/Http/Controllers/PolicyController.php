<?php
namespace App\Http\Controllers;

use App\Models\Policy;

class PolicyController extends Controller
{
    public function show(Policy $policy)
    {
        return view('policies.show', compact('policy'));
    }
}
