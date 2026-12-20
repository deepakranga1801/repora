<?php
namespace App\Http\Controllers;

use App\Models\Inquiry;
use App\Services\QuotationService;
use Illuminate\Http\Request;

class InquiryController extends Controller
{
    public function __construct(private QuotationService $quotations) {}

    public function create()
    {
        return view('inquiry.create');
    }

    public function store(Request $request)
    {
        $data = $request->validate(['email' => 'required|email', 'product' => 'required']);
        $inquiry = Inquiry::create($data);
        $quotation = $this->quotations->quoteFor($inquiry);
        return redirect()->route('quotations.show', $quotation);
    }
}
